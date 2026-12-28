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

type Answer = {
  ready?: boolean
  id?: number
  result?: unknown
  progress?: unknown
  error?: string
}

export function modelProcess(options: ModelProcessOptions) {
  let activeChild: ChildProcess | null = null
  let readyPromise: Promise<ChildProcess> | null = null
  const pending = new Map<number, Pending>()
  let nextId = 1
  let idle: ReturnType<typeof setTimeout> | null = null

  function take(id: number) {
    const entry = pending.get(id)
    if (!entry) return undefined
    pending.delete(id)
    clearTimeout(entry.timer)
    return entry
  }

  function failAll(child: ChildProcess, error: Error) {
    for (const [id, entry] of pending) {
      // A process stopped after a timeout can exit while its replacement
      // already has work; that work isn't its to fail.
      if (entry.child !== child) continue
      take(id)?.reject(error)
    }
  }

  function cancelIdleStop() {
    if (idle) clearTimeout(idle)
    idle = null
  }

  function stop() {
    cancelIdleStop()
    activeChild?.kill()
    activeChild = null
    readyPromise = null
  }

  function scheduleIdleStop(child: ChildProcess) {
    // Count from this process's last answer. A stopped process can still
    // have requests of its own while its replacement is already idle.
    if (activeChild !== child) return
    for (const entry of pending.values()) if (entry.child === child) return
    cancelIdleStop()
    idle = setTimeout(stop, options.idleMs)
    idle.unref()
  }

  function start(): Promise<ChildProcess> {
    if (readyPromise) return readyPromise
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
          if (readyPromise !== ready) {
            child.kill('SIGTERM')
            return reject(
              new Error(`${options.name} was replaced before starting`)
            )
          }
          activeChild = child
          return resolve(child)
        }
        if (!message.id) return
        if ('progress' in message)
          return pending.get(message.id)?.progress?.(message.progress)
        const entry = take(message.id)
        if (!entry) return
        if ('result' in message) entry.resolve(message.result)
        else
          entry.reject(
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
        if (activeChild === child) {
          cancelIdleStop()
          activeChild = null
          if (readyPromise === ready) readyPromise = null
        }
        const error = new Error(
          `${options.name} exited (${signal ?? code})${errors ? `: ${errors.trim().split('\n').pop()}` : ''}`
        )
        reject(error)
        if (signal !== 'SIGTERM') options.logger.debug(error.message)
        failAll(child, error)
      })
    })
    readyPromise = ready
    // A failed start is tried again by the next request without clearing a replacement.
    ready.catch(() => {
      if (readyPromise === ready) readyPromise = null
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
    const id = nextId++
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id)
        reject(new Error(`${options.name} took too long`))
        if (activeChild === child) stop()
      }, options.requestMs)
      pending.set(id, {
        child,
        resolve: resolve as (result: unknown) => void,
        reject,
        progress,
        timer,
      })
      // A process that went away since it was started can't take messages.
      child.send({ id, ...message }, (error) => {
        if (error)
          take(id)?.reject(new Error(`${options.name} could not be reached`))
      })
    }).finally(() => scheduleIdleStop(child))
  }

  /** Starts the process for work that is about to come. */
  const prepare = () => {
    start().then(scheduleIdleStop, () => {})
  }

  return { request, prepare }
}
