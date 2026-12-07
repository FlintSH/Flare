import * as z from 'zod'

import { prisma } from '@/lib/database/prisma'
import { listDrafts, saveDraft } from '@/lib/plugins/drafts'
import { pluginGuide } from '@/lib/plugins/guide'
import { inspectSource } from '@/lib/plugins/install'
import { SOURCE_BYTES } from '@/lib/plugins/limits'
import { type PluginProblem, readPlugin } from '@/lib/plugins/manifest'
import { originWords } from '@/lib/plugins/origin'
import { draftPage } from '@/lib/plugins/paths'
import {
  getPlugin,
  grantedOf,
  listPlugins,
  pluginRuns,
  testPlugin,
  trySource,
} from '@/lib/plugins/service'
import type { TestReport } from '@/lib/plugins/tests'

import { compact } from '../results'
import { ToolError, defineTool } from '../tool'

/**
 * Plugins, for agents: read the guide, list and read what is installed,
 * check and try a source, and save it as a draft for a person to review.
 * Nothing here installs, turns on or changes a plugin; that happens only in
 * the browser, on the draft's review. Secret settings are never answered.
 */

const sourceArg = z
  .string()
  .min(1)
  .max(SOURCE_BYTES)
  .describe('The whole plugin file, TypeScript or JavaScript')

const pluginArg = z
  .string()
  .min(1)
  .max(64)
  .describe("The plugin's `id` from list_plugins, or its `key`")

/** "Line 5, column 3: version must look like 1.0.0". */
function problemWords(problem: PluginProblem) {
  if (!problem.line) return problem.message
  const at = problem.column
    ? `Line ${problem.line}, column ${problem.column}`
    : `Line ${problem.line}`
  return `${at}: ${problem.message}`
}

const problemsSchema = z
  .array(
    z.object({
      message: z.string(),
      line: z.number().optional(),
      column: z.number().optional(),
    })
  )
  .describe('What to fix, each at its line and column when it has one')

const problemRows = (problems: PluginProblem[]) =>
  problems.map((problem) => compact({ ...problem }))

const testsSchema = z.object({
  passed: z.number(),
  failed: z.number(),
  not_run: z
    .number()
    .describe('Cases left out because the run reached its time limit'),
  results: z.array(
    z.object({
      name: z.string(),
      pass: z.boolean(),
      got: z.string().describe('What the plugin did, in words'),
      detail: z.string().optional().describe('Why it failed'),
      logs: z.array(z.string()).optional(),
    })
  ),
})

function testRows(report: TestReport): z.infer<typeof testsSchema> {
  return {
    passed: report.passed,
    failed: report.failed,
    not_run: report.notRun,
    results: report.results.map((result) =>
      compact({
        name: result.name,
        pass: result.pass,
        got: result.got,
        detail: result.detail,
        logs: result.logs.length ? result.logs : undefined,
      })
    ),
  }
}

/** The installed plugin an argument names, by id or key. */
async function pluginNamed(reference: string) {
  const row = await prisma.plugin.findFirst({
    where: { OR: [{ id: reference }, { key: reference }] },
    select: { id: true, source: true, granted: true },
  })
  if (!row)
    throw new ToolError(
      `No plugin is installed as ${reference}. Call list_plugins for their ids.`
    )
  return row
}

const pluginGuideTool = defineTool({
  name: 'plugin_guide',
  blocksOnly: true,
  description:
    'Call this first before writing or changing a Flare plugin. It answers how to work with the plugin tools, the rules a plugin file follows, the reference for every field, hook and setting, the `flare-plugin` types as this Flare has them, and the plugins that come with Flare as examples.',
  input: z.object({}),
  output: z.object({
    flare_version: z.string(),
    examples: z.array(z.object({ key: z.string(), name: z.string() })),
  }),
  async run() {
    const guide = await pluginGuide()
    return {
      structured: {
        flare_version: guide.version,
        examples: guide.examples.map(({ key, name }) => ({ key, name })),
      },
      blocks: [
        { type: 'text', text: guide.guide },
        {
          type: 'text',
          text: `## The flare-plugin types\n\n\`\`\`ts\n${guide.types}\`\`\``,
        },
        ...guide.examples.map((example) => ({
          type: 'text' as const,
          text: `## Example: ${example.name} (${example.key})\n\n\`\`\`ts\n${example.source}\`\`\``,
        })),
      ],
    }
  },
})

const draftRowSchema = z.object({
  id: z.string(),
  name: z.string(),
  version: z.string(),
  plugin_id: z
    .string()
    .optional()
    .describe('The installed plugin it would change; absent for a new one'),
  by: z.string().describe('Who saved it: an account, or its agent'),
  saved_at: z.string(),
  tests: z
    .object({ passed: z.number(), failed: z.number(), not_run: z.number() })
    .optional()
    .describe("Flare's run of its tests when it was saved"),
  review_url: z.string().describe('Where a person reviews and installs it'),
})

const listPluginsTool = defineTool({
  name: 'list_plugins',
  description:
    "The plugins installed on this Flare, in the order their upload checks run, the drafts waiting for review, and the plugins that come with Flare. A plugin's `problem` says when it is paused or failing.",
  input: z.object({}),
  output: z.object({
    plugins_off: z
      .boolean()
      .describe(
        'The server runs no plugins (FLARE_PLUGINS=off); drafts can still be written but not tried or saved'
      ),
    plugins: z.array(
      z.object({
        id: z.string(),
        key: z.string(),
        name: z.string(),
        version: z.string(),
        description: z.string().optional(),
        enabled: z.boolean(),
        runs_for: z
          .enum(['everyone', 'opt-in'])
          .describe(
            '`opt-in`: it runs only for people who turn it on under Profile › Plugins, with their own settings'
          ),
        people: z
          .object({ on: z.number(), troubled: z.number() })
          .optional()
          .describe(
            'For an opt-in plugin: how many people have it on, and for how many of them it is paused or failing'
          ),
        hooks: z.array(z.string()),
        actions: z
          .array(z.string())
          .describe('The titles of the actions it adds to file menus'),
        origin: z.string().describe('Where it came from, in words'),
        problem: z.string().optional(),
        update: z
          .string()
          .optional()
          .describe('A newer version that comes with Flare'),
      })
    ),
    drafts: z.array(draftRowSchema),
    examples: z.array(
      z.object({
        key: z.string(),
        name: z.string(),
        installed_id: z.string().optional(),
      })
    ),
  }),
  async run(_args, { origin }) {
    const [list, drafts] = await Promise.all([listPlugins(), listDrafts()])
    return {
      structured: {
        plugins_off: list.off,
        plugins: list.plugins.map((plugin) =>
          compact({
            id: plugin.id,
            key: plugin.key,
            name: plugin.name,
            version: plugin.version,
            description: plugin.description ?? undefined,
            enabled: plugin.enabled,
            runs_for: plugin.audience,
            people: plugin.audience === 'opt-in' ? plugin.people : undefined,
            hooks: plugin.hooks,
            actions: plugin.actions,
            origin: originWords(plugin.origin),
            problem: plugin.problem ?? undefined,
            update: plugin.update ?? undefined,
          })
        ),
        drafts: drafts.map((draft) =>
          compact({
            id: draft.id,
            name: draft.name,
            version: draft.version,
            plugin_id: draft.plugin?.id,
            by: draft.by,
            saved_at: draft.savedAt,
            tests: draft.tests
              ? {
                  passed: draft.tests.passed,
                  failed: draft.tests.failed,
                  not_run: draft.tests.notRun,
                }
              : undefined,
            review_url: `${origin}${draftPage(draft.id)}`,
          })
        ),
        examples: list.examples.map((example) =>
          compact({
            key: example.key,
            name: example.name,
            installed_id: example.installedId ?? undefined,
          })
        ),
      },
    }
  },
})

const readPluginTool = defineTool({
  name: 'read_plugin',
  description:
    "One installed plugin: its source as installed, whether it is on, what it may do and send to, and its settings. A secret setting says only whether one is saved; its value is never answered. For an opt-in plugin, these settings are the administrator's, used only if it runs for everyone again; each person's own are never answered. To change the plugin, edit this source, raise its version, and call save_plugin_draft with its `plugin_id`.",
  input: z.object({ plugin: pluginArg }),
  output: z.object({
    id: z.string(),
    key: z.string(),
    name: z.string(),
    version: z.string(),
    enabled: z.boolean(),
    runs_for: z
      .enum(['everyone', 'opt-in'])
      .describe(
        '`opt-in`: it runs only for people who turn it on under Profile › Plugins, with their own settings'
      ),
    people: z
      .object({ on: z.number(), troubled: z.number() })
      .optional()
      .describe(
        'For an opt-in plugin: how many people have it on, and for how many of them it is paused or failing'
      ),
    origin: z.string(),
    problem: z.string().optional(),
    paused_at: z
      .string()
      .optional()
      .describe('Its background hook paused itself after failing in a row'),
    actions: z
      .array(z.string())
      .describe('The titles of the actions it adds to file menus'),
    actions_paused_at: z
      .string()
      .optional()
      .describe(
        'Its actions paused themselves after failing in a row, and left file menus'
      ),
    permissions: z.array(z.string()),
    network: z.array(z.string()),
    settings: z.array(
      z.object({
        name: z.string(),
        type: z.string(),
        label: z.string(),
        required: z.boolean(),
        value: z
          .unknown()
          .optional()
          .describe('Absent when not set; a secret is never answered'),
        saved: z
          .boolean()
          .optional()
          .describe('For a secret: whether one is saved'),
      })
    ),
    source: z.string(),
  }),
  async run(args) {
    const row = await pluginNamed(args.plugin)
    const plugin = await getPlugin(row.id)
    return {
      structured: compact({
        id: plugin.id,
        key: plugin.key,
        name: plugin.name,
        version: plugin.version,
        enabled: plugin.enabled,
        runs_for: plugin.audience,
        people: plugin.audience === 'opt-in' ? plugin.people : undefined,
        origin: originWords(plugin.origin),
        problem: plugin.problem ?? undefined,
        paused_at: plugin.pausedAt ?? undefined,
        actions: plugin.actions,
        actions_paused_at: plugin.actionsPausedAt ?? undefined,
        permissions: grantedOf(row).permissions,
        network: plugin.network,
        settings: plugin.settings.map(({ name, field, value }) =>
          field.type === 'secret'
            ? {
                name,
                type: field.type,
                label: field.label,
                required: Boolean(field.required),
                saved: value === true,
              }
            : compact({
                name,
                type: field.type,
                label: field.label,
                required: Boolean(field.required),
                value: value ?? undefined,
              })
        ),
        source: row.source,
      }),
    }
  },
})

const checkPluginTool = defineTool({
  name: 'check_plugin',
  description:
    'Reads a plugin without running it, as the review will: the problems to fix, each at its line and column, or what the review will say it does. With `plugin_id`, it is read as a new version of that installed plugin, and answers what it asks for that the installed version did not.',
  input: z.object({
    source: sourceArg,
    plugin_id: pluginArg
      .optional()
      .describe('Read it as a new version of this installed plugin'),
  }),
  output: z.object({
    ok: z.boolean(),
    problems: problemsSchema.optional(),
    id: z.string().optional(),
    name: z.string().optional(),
    version: z.string().optional(),
    runs_for: z.string().optional(),
    powers: z
      .array(z.object({ when: z.string(), lines: z.array(z.string()) }))
      .optional()
      .describe(
        'What the review lists for each place it runs: what it gets and may do there'
      ),
    tests: z.number().optional(),
    update: z
      .object({
        from_version: z.string(),
        asks: z
          .array(z.string())
          .describe('What it asks for that the installed version did not'),
        stops: z.array(z.string()),
        settings_to_check: z.array(z.string()),
      })
      .optional(),
  }),
  async run(args) {
    const pluginId = args.plugin_id
      ? (await pluginNamed(args.plugin_id)).id
      : undefined
    const read = await inspectSource({
      source: args.source,
      from: 'editor',
      pluginId,
    })
    if (!read.ok)
      return {
        structured: { ok: false, problems: problemRows(read.problems) },
      }
    const { review } = read
    return {
      structured: compact({
        ok: true,
        id: review.manifest.id,
        name: review.manifest.name,
        version: review.manifest.version,
        runs_for: review.runsFor,
        powers: review.powers.map((block) => ({
          when: block.title,
          lines: block.lines,
        })),
        tests: review.manifest.tests.length,
        update: review.update && {
          from_version: review.update.installedVersion,
          asks: review.update.asks,
          stops: review.update.stops,
          settings_to_check: review.update.askSettings,
        },
      }),
    }
  },
})

const changesSchema = z
  .object({
    name: z.string().optional(),
    tags: z.array(z.string()).optional(),
    folder: z.string().optional(),
    expires: z.object({ after: z.string(), then: z.string() }).optional(),
    visibility: z.string().optional(),
  })
  .describe('What it would change')

const tryPluginTool = defineTool({
  name: 'try_plugin',
  description: `Runs a plugin as a simulation, never for real, and answers what it would do: its own \`tests\`, and first a run on a sample \`upload\` (for onUpload) or on one of this account's files (\`file_id\`, for onFileReady, or for the \`action\` you name) when you give one. Nothing is sent, saved or changed: requests are recorded, not sent, and secret settings are stand-ins. Settings start from their defaults; pass \`settings\` to try others. At most one call at a time for each account.`,
  input: z.object({
    source: sourceArg,
    upload: z
      .object({
        name: z.string().trim().min(1).max(255),
        type: z.string().trim().min(1).max(255).describe('MIME type'),
        size_bytes: z.number().int().min(0).optional(),
      })
      .optional()
      .describe('A made-up upload to run onUpload on'),
    file_id: z
      .string()
      .min(1)
      .max(64)
      .optional()
      .describe(
        "One of this account's own files to run onFileReady or `action` on, with its real name, type, folder, visibility and links"
      ),
    action: z
      .string()
      .min(1)
      .max(40)
      .optional()
      .describe(
        'An action to run on `file_id` instead of onFileReady, by its name in `actions`'
      ),
    settings: z
      .record(z.string(), z.unknown())
      .optional()
      .describe('Values for settings that are not secret'),
  }),
  output: z.object({
    ok: z.boolean(),
    problems: problemsSchema.optional(),
    run: z
      .object({
        trigger: z.enum(['upload', 'fileReady', 'action']),
        ending: z.enum(['done', 'refused', 'retry', 'failed']),
        changes: changesSchema,
        refused: z.string().optional(),
        result: z
          .object({ copy: z.string().optional(), toast: z.string().optional() })
          .nullable()
          .optional()
          .describe('What an action handed back: text to copy, or a message'),
        error: z
          .object({ message: z.string(), line: z.number().optional() })
          .optional(),
        requests: z.array(
          z.object({
            method: z.string(),
            host: z.string(),
            path: z.string(),
            body: z.string().optional(),
          })
        ),
        logs: z.array(z.string()),
        duration_ms: z.number(),
      })
      .optional(),
    tests: testsSchema.optional(),
  }),
  async run(args, { principal, requireEffect, origin }) {
    if (args.upload && args.file_id)
      throw new ToolError('Give an `upload` or a `file_id`, not both.')
    if (args.action && !args.file_id)
      throw new ToolError('Give the `file_id` to run the action on.')
    const userId = principal.user.id
    if (!args.upload && !args.file_id) {
      const read = readPlugin(args.source)
      if (!read.ok)
        return {
          structured: { ok: false, problems: problemRows(read.problems) },
        }
      // As in trySource: an agent never hands Flare a secret.
      const settings =
        args.settings &&
        Object.fromEntries(
          Object.entries(args.settings).filter(
            ([name]) => read.manifest.settings[name]?.type !== 'secret'
          )
        )
      const report = await testPlugin(userId, {
        source: args.source,
        settings,
      })
      return {
        structured: { ok: true, tests: testRows(report) },
      }
    }
    if (args.file_id) requireEffect('file_id')
    const tried = await trySource(
      userId,
      {
        source: args.source,
        trigger: args.action ? 'action' : args.upload ? 'upload' : 'fileReady',
        action: args.action,
        sample: args.upload && {
          name: args.upload.name,
          type: args.upload.type,
          size: args.upload.size_bytes,
        },
        fileId: args.file_id,
        settings: args.settings,
      },
      origin
    )
    if (!tried.ok)
      return {
        structured: { ok: false, problems: problemRows(tried.problems) },
      }
    const { run, tests } = tried
    return {
      structured: {
        ok: true,
        run: compact({
          trigger: run.trigger,
          ending: run.ending,
          changes: { ...run.changes },
          refused: run.refused,
          result: run.result && { ...run.result },
          error: run.error && compact({ ...run.error }),
          requests: run.requests.map((request) => compact({ ...request })),
          logs: run.logs,
          duration_ms: run.durationMs,
        }),
        tests: testRows(tests),
      },
    }
  },
})

const savePluginDraftTool = defineTool({
  name: 'save_plugin_draft',
  description:
    'Saves a plugin for a person to review, under Waiting for review on Admin › Plugins, and answers the link to its review. It installs nothing: only a person can install it or apply it, in the browser. Flare runs its tests first and shows its own results on the review. Saving the same plugin again replaces your earlier draft of it. With `plugin_id`, it is a new version of that installed plugin; raise its `version`. Call check_plugin and try_plugin first.',
  input: z.object({
    source: sourceArg,
    plugin_id: pluginArg
      .optional()
      .describe('Save it as a new version of this installed plugin'),
  }),
  output: z.object({
    draft_id: z.string(),
    name: z.string(),
    version: z.string(),
    plugin_id: z.string().optional(),
    review_url: z
      .string()
      .describe('Give this to the person: they review and install it there'),
    tests: z
      .object({ passed: z.number(), failed: z.number(), not_run: z.number() })
      .optional()
      .describe(
        "Flare's run of its tests; absent when Flare was busy testing other plugins, and the review offers Run tests"
      ),
  }),
  async run(args, { principal, origin }) {
    const pluginId = args.plugin_id
      ? (await pluginNamed(args.plugin_id)).id
      : undefined
    const saved = await saveDraft(principal.user.id, {
      source: args.source,
      pluginId,
      // Every credential has a name; this only guards a principal built without one.
      via: principal.via || 'MCP',
    })
    if (!saved.ok)
      throw new ToolError(
        `Not saved: Flare can't read this plugin. ${saved.problems.map(problemWords).join(' ')} Fix these and save again; check_plugin answers the same problems.`
      )
    const { draft } = saved
    return {
      structured: compact({
        draft_id: draft.id,
        name: draft.name,
        version: draft.version,
        plugin_id: draft.plugin?.id,
        review_url: `${origin}${draftPage(draft.id)}`,
        tests: draft.tests
          ? {
              passed: draft.tests.passed,
              failed: draft.tests.failed,
              not_run: draft.tests.notRun,
            }
          : undefined,
      }),
    }
  },
})

const readPluginRunsTool = defineTool({
  name: 'read_plugin_runs',
  description:
    "A plugin's recent runs, newest first, as its Activity shows them: what started each run, the file, how it ended and why, how long it took, where the plugin threw, and the websites it sent to with the status each answered. What the plugin logged and the values it set are answered only for runs it made for this account. Pass `failed: true` to see only failures.",
  input: z.object({
    plugin: pluginArg,
    failed: z.boolean().optional().describe('Only runs that failed'),
    limit: z.number().int().min(1).max(50).optional().describe('Default 20'),
    cursor: z
      .string()
      .max(40)
      .optional()
      .describe('`next_cursor` from the page before'),
  }),
  output: z.object({
    runs: z.array(
      z.object({
        id: z.string(),
        trigger: z.string(),
        status: z.string(),
        outcome: z.string(),
        at: z.string(),
        summary: z.string().describe("Flare's words for what happened"),
        notes: z.array(z.string()).optional(),
        duration_ms: z.number().optional(),
        file: z
          .object({ id: z.string().optional(), name: z.string() })
          .optional(),
        owner: z.string().optional().describe('The person it ran for'),
        error_at: z
          .object({ line: z.number(), column: z.number().optional() })
          .optional(),
        requests: z
          .array(
            z.object({
              method: z.string(),
              host: z.string(),
              status: z.number().optional(),
            })
          )
          .optional(),
        mine: z.boolean().describe('It ran for this account'),
        detail: z
          .object({
            text: z.string().optional(),
            logs: z.array(z.string()),
            error: z.string().optional(),
          })
          .optional()
          .describe("What the plugin wrote; only on this account's runs"),
      })
    ),
    next_cursor: z.string().optional(),
  }),
  async run(args, { principal }) {
    const row = await pluginNamed(args.plugin)
    if (args.cursor && !/^[a-z0-9-]{1,40}$/.test(args.cursor))
      throw new ToolError('That cursor is not one read_plugin_runs gave.')
    const page = await pluginRuns(row.id, principal.user.id, {
      before: args.cursor,
      take: args.limit ?? 20,
      failed: args.failed,
    })
    return {
      structured: compact({
        runs: page.runs.map((run) =>
          compact({
            id: run.id,
            trigger: run.trigger,
            status: run.status,
            outcome: run.outcome,
            at: run.at,
            summary: run.summary,
            notes: run.notes.length ? run.notes : undefined,
            duration_ms: run.durationMs ?? undefined,
            file: run.file
              ? { id: run.file.id ?? undefined, name: run.file.name }
              : undefined,
            owner: run.owner?.name,
            error_at: run.errorAt
              ? {
                  line: run.errorAt.line,
                  column: run.errorAt.column ?? undefined,
                }
              : undefined,
            requests: run.requests.length
              ? run.requests.map((request) => ({
                  method: request.method,
                  host: request.host,
                  status: request.status ?? undefined,
                }))
              : undefined,
            mine: run.mine,
            detail: run.detail
              ? {
                  text: run.detail.text ?? undefined,
                  logs: run.detail.logs,
                  error: run.detail.error ?? undefined,
                }
              : undefined,
          })
        ),
        next_cursor: page.next ?? undefined,
      }),
    }
  },
})

export const pluginTools = [
  pluginGuideTool,
  listPluginsTool,
  readPluginTool,
  checkPluginTool,
  tryPluginTool,
  savePluginDraftTool,
  readPluginRunsTool,
]
