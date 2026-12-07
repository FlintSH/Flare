/**
 * A plugin's own `tests`, run as a simulation in the dry-run host: nothing
 * stored, nothing sent, no file touched. A request answers the status the
 * case names (200 otherwise), and a secret setting stands for the case's
 * own value or `https://` and the first host in `network`, never a saved
 * one. Only someone who manages plugins can start one, and only when they
 * ask (Run tests); reading a plugin never runs anything.
 */
import { type DryAnswers, DryCalls, type SimulatedRequest } from './calls'
import {
  type PickedFile,
  actionCalls,
  actionEnding,
  parseAnswer,
  pickedFile,
  runEnding,
} from './endings'
import { PluginsBusy, type RunOutcome, runInHost, takeSlot } from './host'
import { instanceInfo } from './instance'
import { ACTIONS, DRY_RUNS } from './limits'
import {
  type ActionTestCase,
  type FileTestCase,
  type PluginManifest,
  type PluginTestCase,
  isActionCase,
  isFileCase,
} from './manifest'
import {
  type ActionResult,
  type CaseResult,
  type CaseRun,
  type UploadChanges,
  type UploadView,
  caseSample,
  judgeCase,
  readUploadResult,
} from './results'
import { settingsForRun } from './settings'

export interface TestReport {
  results: CaseResult[]
  passed: number
  failed: number
  /** Cases left out because the run reached its time limit. */
  notRun: number
}

const BUSY = 'Flare is testing other plugins. Try again in a moment.'

/**
 * The address a test case runs on, `instance.url` included: made up, so a
 * case can expect an exact link whatever the instance's address, and passes
 * the same with `npx flare-plugin test`.
 */
const TEST_ORIGIN = 'https://flare.example'

/** People with a dry run going: one each. */
function testing(): Set<string> {
  const store = globalThis as typeof globalThis & {
    [key: symbol]: Set<string> | undefined
  }
  return (store[Symbol.for('flare.plugins.testing')] ??= new Set())
}

interface TestInput {
  code: string
  manifest: PluginManifest
  settings: Record<string, unknown>
  userId: string
}

export function runPluginTests(input: TestInput): Promise<TestReport> {
  return withDryRun(input.userId, (deadline) => runCases(input, deadline))
}

/** One dry run going for each person, in the dry-run host's slots. */
async function withDryRun<T>(
  userId: string,
  work: (deadline: number) => Promise<T>
): Promise<T> {
  const people = testing()
  if (people.has(userId)) throw new PluginsBusy(BUSY)
  people.add(userId)
  const deadline = performance.now() + DRY_RUNS.totalMs
  let release: () => void
  try {
    release = await takeSlot('dry', deadline)
  } catch (error) {
    people.delete(userId)
    if (error instanceof PluginsBusy) throw new PluginsBusy(BUSY)
    throw error
  }
  try {
    return await work(deadline)
  } finally {
    release()
    people.delete(userId)
  }
}

async function runCases(
  input: TestInput,
  deadline: number
): Promise<TestReport> {
  const report: TestReport = { results: [], passed: 0, failed: 0, notRun: 0 }
  const cases = input.manifest.tests.slice(0, DRY_RUNS.cases)
  for (const [index, test] of cases.entries()) {
    const left = Math.round(deadline - performance.now())
    if (left <= 0) {
      report.notRun = cases.length - index
      break
    }
    const sample = caseSample(test)
    const view: UploadView = {
      name: sample.name,
      type: sample.type,
      size: sample.size ?? 1024,
      folder: sample.folder ?? null,
      visibility: sample.visibility ?? 'public',
      hasPassword: sample.hasPassword ?? false,
    }
    const { settings, secrets } = caseSettings(input, test)
    const request = {
      code: input.code,
      kind: 'hook' as const,
      context: {
        settings,
        run: {
          id: `test-${index + 1}`,
          trigger: isActionCase(test)
            ? 'action'
            : isFileCase(test)
              ? 'fileReady'
              : 'upload',
        },
        instance: { ...instanceInfo(), url: TEST_ORIGIN },
      },
      cpuMs: DRY_RUNS.cpuMs,
      wallMs: Math.min(DRY_RUNS.wallMs, left),
    }
    // react-doctor-disable-next-line react-doctor/async-await-in-loop -- cases share the one dry-run slot, in order
    const run = await (isActionCase(test)
      ? actionCase(input.manifest, test, view, secrets, request)
      : isFileCase(test)
        ? fileCase(input.manifest, test, view, secrets, request)
        : uploadCase(input.manifest, view, request))
    const result = judgeCase(test, run)
    report.results.push(result)
    if (result.pass) report.passed++
    else report.failed++
  }
  return report
}

type CaseRequest = Omit<Parameters<typeof runInHost>[1], 'name' | 'input'>

/**
 * A case's settings: the ones being tested over the saved ones, the case's
 * own over both. Every secret becomes a handle for a stand-in URL.
 */
function caseSettings(
  input: { manifest: PluginManifest; settings: Record<string, unknown> },
  test?: PluginTestCase
) {
  const { manifest } = input
  const settings = settingsForRun(manifest.settings, {
    ...input.settings,
    ...test?.settings,
  })
  const secrets: Record<string, string> = {}
  for (const [name, field] of Object.entries(manifest.settings)) {
    if (field.type !== 'secret') continue
    settings[name] = { secret: true, label: name }
    const given = test?.settings?.[name]
    secrets[name] =
      typeof given === 'string' ? given : `https://${manifest.network[0]}/`
  }
  return { settings, secrets }
}

function failure(outcome: RunOutcome & { status: 'error' }) {
  return { message: outcome.error.message, line: outcome.error.line }
}

async function uploadCase(
  manifest: PluginManifest,
  view: UploadView,
  request: CaseRequest
): Promise<CaseRun> {
  const outcome = await runInHost('dry', {
    ...request,
    name: 'onUpload',
    input: view,
  })
  if (outcome.status === 'error')
    return { status: 'error', ...failure(outcome), logs: outcome.logs }
  if (outcome.status === 'missing')
    return {
      status: 'error',
      message: 'onUpload is not a function',
      logs: outcome.logs,
    }
  const read = readUploadResult(
    parseAnswer(outcome.value),
    view,
    manifest.permissions
  )
  return read.ok
    ? { status: 'ok', outcome: read.outcome, logs: outcome.logs }
    : { status: 'error', message: read.message, logs: outcome.logs }
}

/** A sample file's link in a test case. */
export function sampleAddress(view: { name: string }, path: '' | '/raw') {
  return `${TEST_ORIGIN}/test/${encodeURIComponent(view.name)}${path}`
}

/** The link a sample file has for a background hook: only when anyone could open it. */
function sampleLink(view: UploadView, path: '' | '/raw') {
  if (view.visibility !== 'public' || view.hasPassword) return null
  return sampleAddress(view, path)
}

/**
 * Simulated host calls for an action's dry run: `fetch` to the plugin's
 * hosts, answered with `respond`, within an action's request limit.
 */
function actionDryCalls(
  manifest: PluginManifest,
  view: UploadView,
  secrets: Record<string, string>,
  dry: DryAnswers,
  userId = 'test'
) {
  return new DryCalls(
    {
      plugin: {
        id: manifest.id,
        name: manifest.name,
        permissions: [],
        network: manifest.network,
      },
      storeGen: 0,
      actor: { id: userId, name: null },
      fileId: 'test',
      view,
      secrets,
      send: { limit: ACTIONS.requests },
    },
    dry
  )
}

/** An action's run, from what the sandbox answered. */
async function actionRun(
  key: string,
  input: PickedFile,
  request: CaseRequest,
  calls: DryCalls
): Promise<Extract<CaseRun, { status: 'action' }>> {
  const outcome = await runInHost('dry', {
    ...request,
    kind: 'action',
    name: key,
    input,
    onCall: actionCalls(calls),
  })
  await calls.settle()
  const ending = actionEnding(outcome, key)
  return ending.status === 'done'
    ? {
        status: 'action',
        ending: 'done',
        result: ending.result,
        requests: calls.requests,
        logs: outcome.logs,
      }
    : {
        status: 'action',
        ending: 'failed',
        result: null,
        message: ending.message,
        ...(ending.line !== undefined && { line: ending.line }),
        requests: calls.requests,
        logs: outcome.logs,
      }
}

/** A test case for an action, on a sample file whose links its owner can open. */
function actionCase(
  manifest: PluginManifest,
  test: ActionTestCase,
  view: UploadView,
  secrets: Record<string, string>,
  request: CaseRequest
) {
  return actionRun(
    test.action,
    pickedFile(view, {
      page: sampleAddress(view, ''),
      content: sampleAddress(view, '/raw'),
    }),
    request,
    actionDryCalls(manifest, view, secrets, { respond: test.respond ?? {} })
  )
}

async function fileCase(
  manifest: PluginManifest,
  test: FileTestCase,
  view: UploadView,
  secrets: Record<string, string>,
  request: CaseRequest
): Promise<CaseRun> {
  const calls = new DryCalls(
    {
      plugin: {
        id: manifest.id,
        name: manifest.name,
        permissions: manifest.permissions,
        network: manifest.network,
      },
      storeGen: 0,
      actor: { id: 'test', name: null },
      fileId: 'test',
      view,
      secrets,
    },
    { respond: test.respond ?? {} }
  )
  const outcome = await runInHost('dry', {
    ...request,
    name: 'onFileReady',
    input: {
      ...view,
      url: sampleLink(view, ''),
      rawUrl: sampleLink(view, '/raw'),
    },
    onCall: calls.answer,
  })
  await calls.settle()
  return {
    status: 'background',
    ending: runEnding(outcome, calls),
    ...(outcome.status === 'error' && failure(outcome)),
    ...(outcome.status === 'missing' && {
      message: 'onFileReady is not a function',
    }),
    requests: calls.requests,
    changes: calls.applied,
    logs: outcome.logs,
  }
}

/** What Try it shows of one run, on a sample upload or one of your own files. */
export interface TrialRun {
  trigger: 'upload' | 'fileReady' | 'action'
  /** How it ended; for a file-ready hook, how a live run would. */
  ending: 'done' | 'refused' | 'retry' | 'failed'
  changes: UploadChanges
  /** An upload check's refusal, with its message. */
  refused?: string
  /** What an action handed back. */
  result?: ActionResult | null
  error?: { message: string; line?: number }
  requests: SimulatedRequest[]
  logs: string[]
  durationMs: number
}

export type TrialSample =
  | { trigger: 'upload'; view: UploadView }
  | {
      trigger: 'fileReady'
      view: UploadView
      links: { url: string | null; rawUrl: string | null }
    }
  | {
      trigger: 'action'
      /** The action's name in `actions`. */
      action: string
      picked: PickedFile
    }

/**
 * Try it: one run on the sample, then the plugin's own tests, in one
 * dry-run slot. Nothing is sent, stored or changed.
 */
export function runTrial(
  input: TestInput & { sample: TrialSample }
): Promise<{ run: TrialRun; tests: TestReport }> {
  return withDryRun(input.userId, async (deadline) => {
    const started = performance.now()
    const { sample } = input
    const { settings, secrets } = caseSettings(input)
    const request: CaseRequest = {
      code: input.code,
      kind: 'hook',
      context: {
        settings,
        run: { id: 'try', trigger: sample.trigger },
        instance: instanceInfo(),
      },
      cpuMs: DRY_RUNS.cpuMs,
      wallMs: DRY_RUNS.wallMs,
    }
    let run: Omit<TrialRun, 'durationMs'>
    if (sample.trigger === 'action') {
      const calls = actionDryCalls(
        input.manifest,
        sample.picked,
        secrets,
        { respond: {}, detail: true },
        input.userId
      )
      const done = await actionRun(sample.action, sample.picked, request, calls)
      run = {
        trigger: 'action',
        ending: done.ending,
        changes: {},
        result: done.result,
        ...(done.ending === 'failed' && {
          error: {
            message: done.message ?? 'It failed',
            ...(done.line !== undefined && { line: done.line }),
          },
        }),
        requests: calls.simulated,
        logs: done.logs,
      }
    } else if (sample.trigger === 'upload') {
      const done = await uploadCase(input.manifest, sample.view, request)
      run =
        done.status === 'ok'
          ? {
              trigger: 'upload',
              ending: done.outcome.refuse ? 'refused' : 'done',
              changes: done.outcome.refuse ? {} : done.outcome.changes,
              ...(done.outcome.refuse && {
                refused:
                  done.outcome.refuse === true
                    ? 'Refused, without a message'
                    : done.outcome.refuse,
              }),
              requests: [],
              logs: done.logs,
            }
          : {
              trigger: 'upload',
              ending: 'failed',
              changes: {},
              error: {
                message: done.status === 'error' ? done.message : 'Failed',
                ...(done.status === 'error' &&
                  done.line !== undefined && { line: done.line }),
              },
              requests: [],
              logs: done.logs,
            }
    } else {
      const calls = new DryCalls(
        {
          plugin: {
            id: input.manifest.id,
            name: input.manifest.name,
            permissions: input.manifest.permissions,
            network: input.manifest.network,
          },
          storeGen: 0,
          actor: { id: input.userId, name: null },
          fileId: 'try',
          view: sample.view,
          secrets,
        },
        { respond: {}, detail: true }
      )
      const outcome = await runInHost('dry', {
        ...request,
        name: 'onFileReady',
        input: { ...sample.view, ...sample.links },
        onCall: calls.answer,
      })
      await calls.settle()
      const ending = runEnding(outcome, calls)
      run = {
        trigger: 'fileReady',
        ending: ending.status,
        changes: calls.applied,
        ...(outcome.status === 'error' && { error: failure(outcome) }),
        ...(outcome.status === 'missing' && {
          error: { message: 'onFileReady is not a function' },
        }),
        requests: calls.simulated,
        logs: outcome.logs,
      }
    }
    const durationMs = Math.round(performance.now() - started)
    const tests = await runCases(input, deadline)
    return { run: { ...run, durationMs }, tests }
  })
}
