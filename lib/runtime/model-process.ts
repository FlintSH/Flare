import { type ChildProcess, fork } from 'node:child_process'

import type { Logger } from '@/lib/logger'

/**
 * A model, or image work, in its own process apart from the web server. The
 * process starts when there is work, answers one message at a time per
 * request ID, and stops after a few idle minutes, so the model's memory goes
 * back to the system in between.
 *
 * The script sends `{ ready: true }` once it is listening. It answers
 * `{ id, ...message }` with `{ id, result }` or `{ id, error }`, and may send
 * `{ id, progress }` before that.
 */
export interface ModelProcessOptions {
  /** For error messages: "Visual search embedder". */
  name: string
  /** The script's path, read when the process starts. */
  script: () => string
  /** Arguments, read when the process starts. */
  args: () => string[]
  /** Environment defaults; the server's own variables win. */
  env?: Record<string, string>
  /** The process stops after this long without work. */
  idleMs: number
  /** One request may take this long, starting the process included. */
  requestMs: number
  logger: Pick<Logger, 'debug'>
}

/** The script's own error answer. Any other error means the process was lost. */
export class AnsweredError extends Error {}

type Pending = {
  /** The process the request went to; only its exit fails the request. */
  child: ChildProcess
  resolve: (result: unknown) => void
  reject: (error: Error) => void
  progress?: (progress: unknown) => void
  timer: ReturnType<typeof setTimeout>
}

type ProcessState = {
  child: ChildProcess | null
  ready: Promise<ChildProcess> | null
  pending: Map<number, Pending>
  nextId: number
  idle: ReturnType<typeof setTimeout> | null
}

type Answer = {
  ready?: boolean
  id?: number
  result?: unknown
  progress?: unknown
  error?: string
}

export function modelProcess(options: ModelProcessOptions) {
  const state: ProcessState = {
    child: null,
    ready: null,
    pending: new Map(),
    nextId: 1,
    idle: null,
  }

  function failAll(child: ChildProcess, error: Error) {
    for (const [id, pending] of state.pending) {
      // A process stopped after a timeout can exit while its replacement
      // already has work; that work isn't its to fail.
      if (pending.child !== child) continue
      clearTimeout(pending.timer)
      pending.reject(error)
      state.pending.delete(id)
    }
  }

  function cancelIdleStop() {
    if (state.idle) clearTimeout(state.idle)
    state.idle = null
  }

  function stop() {
    cancelIdleStop()
    state.child?.kill()
    state.child = null
    state.ready = null
  }

  function scheduleIdleStop(child: ChildProcess) {
    // Count from this process's last answer. A stopped process can still
    // have requests of its own while its replacement is already idle.
    if (state.child !== child) return
    for (const pending of state.pending.values())
      if (pending.child === child) return
    cancelIdleStop()
    state.idle = setTimeout(stop, options.idleMs)
    state.idle.unref()
  }

  function start(): Promise<ChildProcess> {
    if (state.ready) return state.ready
    const ready = new Promise<ChildProcess>((resolve, reject) => {
      const child = fork(options.script(), options.args(), {
        // Pixels travel as bytes, not JSON number lists.
        serialization: 'advanced',
        execArgv: [],
        env: { ...options.env, ...process.env },
        stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
      })
      let errors = ''
      // A process that never says it's ready is stopped, so the next
      // request starts another instead of waiting on this one forever.
      const startup = setTimeout(() => {
        reject(new Error(`${options.name} did not start`))
        child.kill('SIGKILL')
      }, options.requestMs)
      child.stderr?.on('data', (chunk: Buffer) => {
        if (errors.length < 2000) errors += chunk.toString()
      })
      child.on('message', (message: Answer) => {
        if (message.ready) {
          clearTimeout(startup)
          if (state.ready !== ready) {
            child.kill('SIGTERM')
            reject(new Error(`${options.name} was replaced before starting`))
            return
          }
          state.child = child
          resolve(child)
          return
        }
        const pending = message.id ? state.pending.get(message.id) : undefined
        if (!pending || !message.id) return
        if ('progress' in message) {
          pending.progress?.(message.progress)
          return
        }
        state.pending.delete(message.id)
        clearTimeout(pending.timer)
        if ('result' in message) pending.resolve(message.result)
        else
          pending.reject(
            new AnsweredError(message.error ?? `${options.name} failed`)
          )
      })
      child.on('error', (error) => {
        clearTimeout(startup)
        reject(error)
      })
      child.on('exit', (code, signal) => {
        clearTimeout(startup)
        // One that exits before it is ready is cleared by the catch below.
        if (state.child === child) {
          cancelIdleStop()
          state.child = null
          if (state.ready === ready) state.ready = null
        }
        const error = new Error(
          `${options.name} exited (${signal ?? code})${errors ? `: ${errors.trim().split('\n').pop()}` : ''}`
        )
        reject(error)
        if (signal !== 'SIGTERM') options.logger.debug(error.message)
        failAll(child, error)
      })
    })
    state.ready = ready
    // A failed start is tried again by the next request without clearing a replacement.
    ready.catch(() => {
      if (state.ready === ready) state.ready = null
    })
    return ready
  }

  /**
   * Sends one message and waits for its answer. A request that runs past
   * the limit stops the process, which may be stuck holding a core; the
   * next request starts a fresh one.
   */
  async function request<T>(
    message: Record<string, unknown>,
    progress?: (progress: unknown) => void
  ): Promise<T> {
    const child = await start()
    cancelIdleStop()
    const id = state.nextId++
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        state.pending.delete(id)
        reject(new Error(`${options.name} took too long`))
        if (state.child === child) stop()
      }, options.requestMs)
      state.pending.set(id, {
        child,
        resolve: resolve as (result: unknown) => void,
        reject,
        progress,
        timer,
      })
      // A process that went away since it was started can't take messages.
      child.send({ id, ...message }, (error) => {
        if (!error || !state.pending.has(id)) return
        state.pending.delete(id)
        clearTimeout(timer)
        reject(new Error(`${options.name} could not be reached`))
      })
    }).finally(() => scheduleIdleStop(child))
  }

  /** Starts the process for work that is about to come. */
  function prepare() {
    start().then(scheduleIdleStop, () => {})
  }

  return { request, prepare }
}
