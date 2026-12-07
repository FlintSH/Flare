import { type ChildProcess, fork } from 'node:child_process'
import { existsSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'

import { HttpError } from '@/lib/http/errors'
import { loggers } from '@/lib/logger'

import { BACKGROUND, DRY_RUNS, SANDBOX, UPLOAD_CHECKS } from './limits'

/**
 * The processes plugins run in (`scripts/plugins/host.mjs`), one for each
 * kind of work so a busy background plugin never delays an upload. Each has a
 * fixed number of slots, and nothing waits for one without a limit: past it,
 * the caller is told at once (`PluginsBusy`).
 *
 * A run that goes over its budget is stopped inside the sandbox; the process
 * is restarted only if it stops answering, and the runs it had are failed.
 */
export type HostKind = 'upload' | 'background' | 'dry'

const HOSTS: Record<HostKind, { slots: number; waiting: number }> = {
  upload: { slots: UPLOAD_CHECKS.slots, waiting: UPLOAD_CHECKS.waiting },
  background: { slots: BACKGROUND.slots, waiting: 0 },
  dry: { slots: DRY_RUNS.slots, waiting: DRY_RUNS.waiting },
}

/** A host with no runs for this long stops, giving its memory back. */
const IDLE_MS = 10 * 60_000
/** How long a host may take to start. */
const START_MS = 15_000
/** How long past a run's own wall time before its host counts as stuck. */
const STUCK_MS = 3_000
/** After a host fails to start, runs fail at once for this long instead of starting another. */
const RETRY_START_MS = 30_000

/** What a host call answers: a value, or an error the plugin sees thrown. */
export type CallAnswer =
  | { value: unknown }
  | {
      error: {
        message: string
        name?: string
        /** A `FetchError`'s status and host. */
        status?: number
        host?: string
      }
    }

export interface RunRequest {
  code: string
  kind: 'hook' | 'action'
  /** The hook, or the action's name in `actions`. */
  name: string
  input: unknown
  context: {
    settings: Record<string, unknown>
    run: { id: string; trigger: string }
    instance: { url: string; version: string }
  }
  cpuMs: number
  wallMs: number
  /**
   * Answers the run's host calls (`fetch`, `store`, `file.update`) in this
   * process, for real or, in a dry run, from a simulation. Without it every
   * call is refused, as for upload checks.
   */
  onCall?: (name: string, args: unknown) => Promise<CallAnswer>
}

export interface RunError {
  name: string
  message: string
  /**
   * Flare's reason: `cpu` and `wall` for time limits, `memory`, `stack`,
   * `stalled`, `crashed` when the host stopped.
   */
  code?: string
  /** A `FetchError`'s status. */
  status?: number
  line?: number
  column?: number
}

export type RunOutcome = {
  logs: string[]
  logsCut: boolean
  cpuMs: number
} & (
  | { status: 'ok'; value: unknown }
  | { status: 'missing' }
  | { status: 'error'; error: RunError }
)

export class PluginsBusy extends HttpError {
  constructor(message = 'Plugins are busy. Try again.') {
    super(429, message, { headers: { 'Retry-After': '5' } })
    this.name = 'PluginsBusy'
  }
}

type Waiter = {
  resolve: () => void
  reject: (error: Error) => void
  timer?: ReturnType<typeof setTimeout>
}

type Running = {
  child: ChildProcess
  resolve: (outcome: RunOutcome) => void
  timer: ReturnType<typeof setTimeout>
  onCall?: RunRequest['onCall']
}

type HostState = {
  child: ChildProcess | null
  ready: Promise<ChildProcess> | null
  /** One still starting, so stopping hosts stops it too. */
  starting: ChildProcess | null
  busy: number
  waiters: Waiter[]
  runs: Map<number, Running>
  nextId: number
  idle: ReturnType<typeof setTimeout> | null
  /** Until when a host that failed to start isn't tried again. */
  failedUntil: number
}

function state(kind: HostKind): HostState {
  // Route bundles each load their own copy of this module; they share hosts.
  const store = globalThis as typeof globalThis & {
    [key: symbol]: HostState | undefined
  }
  return (store[Symbol.for(`flare.plugins.host.${kind}`)] ??= {
    child: null,
    ready: null,
    starting: null,
    busy: 0,
    waiters: [],
    runs: new Map(),
    nextId: 1,
    idle: null,
    failedUntil: 0,
  })
}

/**
 * Where the host script and the QuickJS packages are. Flare's own directory
 * by default; the `flare-plugin` package points it at itself.
 */
let location: { root: string; script: string } | null = null

/**
 * Runs hosts from `script`, loading QuickJS from the packages `root`'s
 * `package.json` resolves. For the `flare-plugin` package.
 */
export function locateSandbox(root: string, script: string) {
  location = { root, script }
}

function hostScript() {
  // The path is built in the call, as in `lib/runtime/model-process.ts`,
  // so the bundler leaves it alone instead of resolving it as a module.
  return (
    location?.script ??
    join(
      /* turbopackIgnore: true */ process.cwd(),
      'scripts',
      'plugins',
      'host.mjs'
    )
  )
}

/**
 * The node_modules a package's directory sits in, which also holds its
 * dependencies' links that Node reads while resolving them. Either
 * separator, so the `flare-plugin` command works on Windows too.
 */
export function enclosingModules(directory: string) {
  const at = directory.replaceAll('\\', '/').lastIndexOf('/node_modules/')
  if (at < 0) throw new Error(`QuickJS isn't in a node_modules: ${directory}`)
  return directory.slice(0, at + '/node_modules'.length)
}

/** The QuickJS files the host loads, and the directories it may read. */
function sandboxFiles() {
  const root = location?.root ?? /* turbopackIgnore: true */ process.cwd()
  const require = createRequire(join(root, 'package.json'))
  const core = realpathSync(require.resolve('quickjs-emscripten-core'))
  const variant = realpathSync(
    require.resolve('@jitl/quickjs-wasmfile-release-sync')
  )
  const types = [core, variant].map((entry) =>
    realpathSync(createRequire(entry).resolve('@jitl/quickjs-ffi-types'))
  )
  const packageRoot = (entry: string) => {
    let directory = dirname(entry)
    while (!existsSync(join(directory, 'package.json')))
      directory = dirname(directory)
    return directory
  }
  return {
    paths: {
      core: core.replace(/\.js$/, '.mjs'),
      variant: variant.replace(/\.js$/, '.mjs'),
      wasm: join(dirname(variant), 'emscripten-module.wasm'),
    },
    readable: [
      hostScript(),
      ...new Set(
        [core, variant, ...types].map((entry) =>
          enclosingModules(packageRoot(entry))
        )
      ),
    ],
  }
}

function fail(host: HostState, child: ChildProcess, message: string) {
  for (const [id, run] of host.runs) {
    if (run.child !== child) continue
    clearTimeout(run.timer)
    host.runs.delete(id)
    run.resolve({
      status: 'error',
      error: { name: 'Error', message, code: 'crashed' },
      logs: [],
      logsCut: false,
      cpuMs: 0,
    })
  }
}

/** A host stopped on purpose before it was ready. */
class HostStopped extends Error {
  constructor() {
    super('The plugin host was stopped')
  }
}

function start(kind: HostKind): Promise<ChildProcess> {
  const host = state(kind)
  if (host.ready) return host.ready
  const ready = new Promise<ChildProcess>((resolve, reject) => {
    const files = sandboxFiles()
    const child = fork(hostScript(), [JSON.stringify(files.paths)], {
      // Nothing of Flare's environment, its secrets included, reaches it.
      env: {} as NodeJS.ProcessEnv,
      execArgv: [
        '--permission',
        ...files.readable.map((path) => `--allow-fs-read=${path}`),
        '--max-old-space-size=192',
      ],
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    })
    host.starting = child
    let errors = ''
    const startup = setTimeout(() => {
      reject(new Error('The plugin host did not start'))
      child.kill('SIGKILL')
    }, START_MS)
    child.stderr?.on('data', (chunk: Buffer) => {
      if (errors.length < 4000) errors += chunk.toString()
    })
    child.on('message', (message: Record<string, unknown>) => {
      if (message.ready) {
        clearTimeout(startup)
        if (host.starting === child) host.starting = null
        host.child = child
        resolve(child)
        // Also when the run that started it gave up waiting: a host nobody
        // uses still stops.
        scheduleIdleStop(kind)
        return
      }
      if (message.type === 'done') {
        const run = host.runs.get(message.id as number)
        if (!run) return
        host.runs.delete(message.id as number)
        clearTimeout(run.timer)
        run.resolve(message.outcome as RunOutcome)
      } else if (message.type === 'call') {
        void answerCall(host, child, message)
      }
    })
    child.on('error', (error) => {
      clearTimeout(startup)
      reject(error)
    })
    child.on('exit', (code, signal) => {
      clearTimeout(startup)
      if (host.starting === child) host.starting = null
      if (host.child === child) {
        host.child = null
        host.ready = null
      }
      const detail = errors.trim().split('\n').slice(-3).join(' ')
      // SIGTERM is Flare stopping it, which isn't a failure to start.
      reject(
        signal === 'SIGTERM'
          ? new HostStopped()
          : new Error(`The plugin host exited (${signal ?? code}) ${detail}`)
      )
      if (signal !== 'SIGTERM')
        loggers.plugins.warn('A plugin host stopped', {
          kind,
          code,
          signal,
          error: detail || undefined,
        })
      fail(host, child, 'The plugin host stopped')
    })
  })
  host.ready = ready
  ready.catch((error: unknown) => {
    if (host.ready === ready) host.ready = null
    if (error instanceof HostStopped) return
    host.failedUntil = Date.now() + RETRY_START_MS
    loggers.plugins.warn('A plugin host could not start', {
      kind,
      error: error instanceof Error ? error.message : String(error),
    })
  })
  return ready
}

/**
 * Answers one host call with its run's handler. Upload checks have none, so
 * anything they ask is refused. The reply carries the call's own number, so
 * one from a run that has ended is dropped by the sandbox.
 */
async function answerCall(
  host: HostState,
  child: ChildProcess,
  message: Record<string, unknown>
) {
  const run = host.runs.get(message.id as number)
  let answer: CallAnswer
  if (!run?.onCall || run.child !== child)
    answer = {
      error: { message: `${String(message.name)} is not available here` },
    }
  else {
    let args: unknown
    try {
      args = JSON.parse(String(message.args))
    } catch {
      args = null
    }
    try {
      answer = await run.onCall(String(message.name), args)
    } catch (error) {
      loggers.plugins.warn('A plugin host call failed', {
        call: String(message.name),
        error: error instanceof Error ? error.message : String(error),
      })
      answer = { error: { message: 'Flare could not complete this call' } }
    }
  }
  if (!child.connected) return
  child.send({ type: 'reply', id: message.id, call: message.call, answer })
}

function scheduleIdleStop(kind: HostKind) {
  const host = state(kind)
  if (host.idle) clearTimeout(host.idle)
  host.idle = setTimeout(() => {
    if (host.busy === 0 && host.runs.size === 0) {
      host.child?.kill('SIGTERM')
      host.child = null
      host.ready = null
    } else scheduleIdleStop(kind)
  }, IDLE_MS)
  host.idle.unref()
}

/** Slots no run holds right now. */
export function freeSlots(kind: HostKind) {
  return HOSTS[kind].slots - state(kind).busy
}

/**
 * Takes one of the host's slots, waiting at most until `deadline` (a
 * `performance.now()` time). Throws `PluginsBusy` when the line is full or
 * the deadline passes first. Call the result to give the slot back.
 */
export async function takeSlot(
  kind: HostKind,
  deadline?: number
): Promise<() => void> {
  const host = state(kind)
  const limits = HOSTS[kind]
  let released = false
  const release = () => {
    if (released) return
    released = true
    const next = host.waiters.shift()
    if (next) {
      if (next.timer) clearTimeout(next.timer)
      next.resolve()
    } else host.busy--
  }
  if (host.busy < limits.slots) {
    host.busy++
    return release
  }
  if (host.waiters.length >= limits.waiting) throw new PluginsBusy()
  await new Promise<void>((resolve, reject) => {
    const waiter: Waiter = { resolve, reject }
    if (deadline !== undefined)
      waiter.timer = setTimeout(
        () => {
          const index = host.waiters.indexOf(waiter)
          if (index >= 0) host.waiters.splice(index, 1)
          reject(new PluginsBusy())
        },
        Math.max(0, deadline - performance.now())
      )
    host.waiters.push(waiter)
  })
  return release
}

function failed(message: string, code: string): RunOutcome {
  return {
    status: 'error',
    error: { name: 'Error', message, code },
    logs: [],
    logsCut: false,
    cpuMs: 0,
  }
}

/**
 * Runs one hook in a slot the caller already holds. Never throws: a host
 * that can't start, or doesn't within the run's wall time, is a failed run
 * (`crashed`, or `wall`), and the run gets what's left of its time after the
 * start.
 */
export async function runInHost(
  kind: HostKind,
  request: RunRequest
): Promise<RunOutcome> {
  const host = state(kind)
  if (!host.child && Date.now() < host.failedUntil)
    return failed('The plugin host could not start', 'crashed')
  const begun = performance.now()
  let timer: ReturnType<typeof setTimeout> | undefined
  let started: ChildProcess | null
  try {
    started = await Promise.race([
      start(kind),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), request.wallMs)
      }),
    ])
  } catch {
    return failed('The plugin host could not start', 'crashed')
  } finally {
    clearTimeout(timer)
  }
  const wallMs = Math.round(request.wallMs - (performance.now() - begun))
  if (!started || wallMs <= 0)
    return failed('The plugin host took too long to start', 'wall')
  const child = started
  scheduleIdleStop(kind)
  const id = host.nextId++
  const { onCall, ...message } = request
  return new Promise<RunOutcome>((resolve) => {
    const timer = setTimeout(() => {
      // The sandbox stops a run at its wall time; one that hasn't answered
      // well after it means the process itself is stuck.
      loggers.plugins.warn('A plugin host stopped answering', { kind })
      child.kill('SIGKILL')
    }, wallMs + STUCK_MS)
    host.runs.set(id, { child, resolve, timer, onCall })
    child.send(
      {
        type: 'run',
        id,
        ...message,
        wallMs,
        limits: {
          ...SANDBOX,
          cpuMs: request.cpuMs,
          wallMs,
        },
      },
      (error) => {
        if (!error || !host.runs.has(id)) return
        host.runs.delete(id)
        clearTimeout(timer)
        resolve({
          status: 'error',
          error: {
            name: 'Error',
            message: 'The plugin host could not be reached',
            code: 'crashed',
          },
          logs: [],
          logsCut: false,
          cpuMs: 0,
        })
      }
    )
  })
}

/** Stops every host, for tests. */
export function stopHosts() {
  for (const kind of Object.keys(HOSTS) as HostKind[]) {
    const host = state(kind)
    host.child?.kill('SIGTERM')
    host.starting?.kill('SIGTERM')
    host.child = null
    host.starting = null
    host.ready = null
    host.failedUntil = 0
    if (host.idle) clearTimeout(host.idle)
  }
}
