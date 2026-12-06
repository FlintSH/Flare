/**
 * A plugin's own `tests`, run as a simulation in the dry-run host: nothing
 * stored, nothing sent, no file touched. A request answers the status the
 * case names (200 otherwise), and a secret setting stands for the case's
 * own value or `https://` and the first host in `network`, never a saved
 * one. Only someone who manages plugins can start one, and only when they
 * ask (Run tests); reading a plugin never runs anything.
 */
import { runEnding } from './background'
import { RunCalls } from './calls'
import { PluginsBusy, type RunOutcome, runInHost, takeSlot } from './host'
import { instanceInfo } from './instance'
import { DRY_RUNS } from './limits'
import {
  type FileTestCase,
  type PluginManifest,
  type PluginTestCase,
  isFileCase,
} from './manifest'
import {
  type CaseResult,
  type CaseRun,
  type UploadView,
  judgeCase,
  readUploadResult,
} from './results'
import { settingsForRun } from './settings'
import { parseAnswer } from './uploads'

export interface TestReport {
  results: CaseResult[]
  passed: number
  failed: number
  /** Cases left out because the run reached its time limit. */
  notRun: number
}

const BUSY = 'Flare is testing other plugins. Try again in a moment.'

/** People with a dry run going: one each. */
function testing(): Set<string> {
  const store = globalThis as typeof globalThis & {
    [key: symbol]: Set<string> | undefined
  }
  return (store[Symbol.for('flare.plugins.testing')] ??= new Set())
}

export async function runPluginTests(input: {
  code: string
  manifest: PluginManifest
  settings: Record<string, unknown>
  userId: string
}): Promise<TestReport> {
  const people = testing()
  if (people.has(input.userId)) throw new PluginsBusy(BUSY)
  people.add(input.userId)
  const deadline = performance.now() + DRY_RUNS.totalMs
  let release: () => void
  try {
    release = await takeSlot('dry', deadline)
  } catch (error) {
    people.delete(input.userId)
    if (error instanceof PluginsBusy) throw new PluginsBusy(BUSY)
    throw error
  }
  const report: TestReport = { results: [], passed: 0, failed: 0, notRun: 0 }
  try {
    const cases = input.manifest.tests.slice(0, DRY_RUNS.cases)
    for (const [index, test] of cases.entries()) {
      const left = Math.round(deadline - performance.now())
      if (left <= 0) {
        report.notRun = cases.length - index
        break
      }
      const sample = isFileCase(test) ? test.file : test.upload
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
            trigger: isFileCase(test) ? 'fileReady' : 'upload',
          },
          instance: instanceInfo(),
        },
        cpuMs: DRY_RUNS.cpuMs,
        wallMs: Math.min(DRY_RUNS.wallMs, left),
      }
      // react-doctor-disable-next-line react-doctor/async-await-in-loop -- cases share the one dry-run slot, in order
      const run = await (isFileCase(test)
        ? fileCase(input.manifest, test, view, secrets, request)
        : uploadCase(input.manifest, view, request))
      const result = judgeCase(test, run)
      report.results.push(result)
      if (result.pass) report.passed++
      else report.failed++
    }
    return report
  } finally {
    release()
    people.delete(input.userId)
  }
}

type CaseRequest = Omit<Parameters<typeof runInHost>[1], 'name' | 'input'>

/**
 * A case's settings: the ones being tested over the saved ones, the case's
 * own over both. Every secret becomes a handle for a stand-in URL.
 */
function caseSettings(
  input: { manifest: PluginManifest; settings: Record<string, unknown> },
  test: PluginTestCase
) {
  const { manifest } = input
  const settings = settingsForRun(manifest.settings, {
    ...input.settings,
    ...test.settings,
  })
  const secrets: Record<string, string> = {}
  for (const [name, field] of Object.entries(manifest.settings)) {
    if (field.type !== 'secret') continue
    settings[name] = { secret: true, label: name }
    const given = test.settings?.[name]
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

/** The link a sample file has: one on this instance, when anyone could open it. */
function sampleLink(view: UploadView, path: string) {
  if (view.visibility !== 'public' || view.hasPassword) return null
  const origin = instanceInfo().url || 'https://flare.example'
  return `${origin}/test/${encodeURIComponent(view.name)}${path}`
}

async function fileCase(
  manifest: PluginManifest,
  test: FileTestCase,
  view: UploadView,
  secrets: Record<string, string>,
  request: CaseRequest
): Promise<CaseRun> {
  const calls = new RunCalls({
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
    dry: { respond: test.respond ?? {} },
  })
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
