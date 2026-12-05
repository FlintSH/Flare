import { type ChildProcess, fork } from 'node:child_process'
import { join } from 'node:path'

import { loggers } from '@/lib/logger'

import { modelDirectory } from './model'

const logger = loggers.visualSearch

/** The embedder stops after this long without work, returning its memory. */
const IDLE_MS = 5 * 60 * 1000
/** One embedding may take this long, starting the process and loading included. */
const REQUEST_MS = 60 * 1000

type Pending = {
  resolve: (vectors: Float32Array[]) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}

type EmbedderState = {
  child: ChildProcess | null
  ready: Promise<ChildProcess> | null
  pending: Map<number, Pending>
  nextId: number
  idle: ReturnType<typeof setTimeout> | null
}

// Route bundles each load their own copy of this module; they share one process.
const stateKey = Symbol.for('flare.search.visualEmbedder')
const processState = globalThis as typeof globalThis & {
  [stateKey]?: EmbedderState
}
const state: EmbedderState = (processState[stateKey] ??= {
  child: null,
  ready: null,
  pending: new Map(),
  nextId: 1,
  idle: null,
})

function failAll(error: Error) {
  for (const [id, pending] of state.pending) {
    clearTimeout(pending.timer)
    pending.reject(error)
    state.pending.delete(id)
  }
}

function stop() {
  if (state.idle) clearTimeout(state.idle)
  state.idle = null
  state.child?.kill()
  state.child = null
  state.ready = null
}

function scheduleIdleStop() {
  if (state.idle) clearTimeout(state.idle)
  state.idle = setTimeout(() => {
    if (state.pending.size === 0) stop()
    else scheduleIdleStop()
  }, IDLE_MS)
  state.idle.unref()
}

function start(): Promise<ChildProcess> {
  if (state.ready) return state.ready
  state.ready = new Promise<ChildProcess>((resolve, reject) => {
    const script = join(
      /* turbopackIgnore: true */ process.cwd(),
      'scripts',
      'visual-search',
      'embedder.mjs'
    )
    const child = fork(script, [modelDirectory().path], {
      // Frames travel as bytes, not JSON number lists.
      serialization: 'advanced',
      execArgv: [],
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    })
    let errors = ''
    child.stderr?.on('data', (chunk: Buffer) => {
      if (errors.length < 2000) errors += chunk.toString()
    })
    child.on(
      'message',
      (message: {
        ready?: boolean
        id?: number
        vectors?: Float32Array[]
        error?: string
      }) => {
        if (message.ready) {
          state.child = child
          resolve(child)
          return
        }
        const pending = message.id ? state.pending.get(message.id) : undefined
        if (!pending || !message.id) return
        state.pending.delete(message.id)
        clearTimeout(pending.timer)
        if (message.vectors) pending.resolve(message.vectors)
        else pending.reject(new Error(message.error ?? 'Embedding failed'))
      }
    )
    child.on('error', (error) => {
      reject(error)
    })
    child.on('exit', (code, signal) => {
      // One that exits before it is ready is cleared by the catch below.
      if (state.child === child) {
        state.child = null
        state.ready = null
      }
      const error = new Error(
        `Visual search embedder exited (${signal ?? code})${errors ? `: ${errors.trim().split('\n').pop()}` : ''}`
      )
      reject(error)
      if (signal !== 'SIGTERM') logger.debug(error.message)
      failAll(error)
    })
  })
  // A failed start is tried again by the next request.
  state.ready.catch(() => {
    state.ready = null
  })
  return state.ready
}

async function request(
  message: { kind: 'text'; text: string } | { kind: 'image'; frames: Buffer[] }
): Promise<Float32Array[]> {
  const child = await start()
  scheduleIdleStop()
  const id = state.nextId++
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      state.pending.delete(id)
      reject(new Error('Embedding took too long'))
      // A stuck model holds a core; the next request starts a fresh one.
      if (state.child === child) stop()
    }, REQUEST_MS)
    state.pending.set(id, { resolve, reject, timer })
    child.send({ id, ...message })
  })
}

/** A unit-length vector for a search query. */
export async function embedText(text: string): Promise<Float32Array> {
  const [vector] = await request({ kind: 'text', text })
  return vector
}

/**
 * One unit-length vector for each frame. Frames are 224 × 224 RGB, 3 bytes
 * a pixel, as `frames.ts` makes them.
 */
export function embedFrames(frames: Buffer[]): Promise<Float32Array[]> {
  return request({ kind: 'image', frames })
}
