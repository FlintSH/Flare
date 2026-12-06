/**
 * A plugin's own `tests`, run as a simulation in the dry-run host: no
 * settings but the ones a case names, nothing stored, nothing sent, no file
 * touched. Only someone who manages plugins can start one, and only when
 * they ask (Run tests); reading a plugin never runs anything.
 */
import { PluginsBusy, runInHost, takeSlot } from './host'
import { instanceInfo } from './instance'
import { DRY_RUNS } from './limits'
import type { PluginManifest } from './manifest'
import {
  type CaseResult,
  type CaseRun,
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
      const view = {
        name: test.upload.name,
        type: test.upload.type,
        size: test.upload.size ?? 1024,
        folder: test.upload.folder ?? null,
        visibility: test.upload.visibility ?? 'public',
        hasPassword: test.upload.hasPassword ?? false,
      } as const
      // react-doctor-disable-next-line react-doctor/async-await-in-loop -- cases share the one dry-run slot, in order
      const outcome = await runInHost('dry', {
        code: input.code,
        kind: 'hook',
        name: 'onUpload',
        input: view,
        context: {
          settings: settingsForRun(input.manifest.settings, {
            ...input.settings,
            ...test.settings,
          }),
          run: { id: `test-${index + 1}`, trigger: 'upload' },
          instance: instanceInfo(),
        },
        cpuMs: DRY_RUNS.cpuMs,
        wallMs: Math.min(DRY_RUNS.wallMs, left),
        mode: 'dry',
      })
      let run: CaseRun
      if (outcome.status === 'error')
        run = {
          status: 'error',
          message: outcome.error.message,
          line: outcome.error.line,
          logs: outcome.logs,
        }
      else if (outcome.status === 'missing')
        run = {
          status: 'error',
          message: 'onUpload is not a function',
          logs: outcome.logs,
        }
      else {
        const read = readUploadResult(
          typeof outcome.value === 'string'
            ? JSON.parse(outcome.value)
            : outcome.value,
          view,
          input.manifest.permissions
        )
        run = read.ok
          ? { status: 'ok', outcome: read.outcome, logs: outcome.logs }
          : { status: 'error', message: read.message, logs: outcome.logs }
      }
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
