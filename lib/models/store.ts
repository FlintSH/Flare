import { createHash, randomUUID } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { access, mkdir, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'

import type { Logger } from '@/lib/logger'

/**
 * One file of a model, pinned to a revision of a Hugging Face repository
 * and checked against its SHA-256 before it is used, so a changed or
 * damaged download is never loaded.
 */
export interface ModelFile {
  /** The name it is kept under. */
  name: string
  repository: string
  revision: string
  /** Its path in the repository. */
  remote: string
  bytes: number
  sha256: string
}

export interface ModelSpec {
  /** Also the folder it is kept in. */
  id: string
  name: string
  /** What the model does, for messages: "visual search", "text reading". */
  purpose: string
  /** A directory that already holds the files; nothing is downloaded then. */
  directoryEnv: string
  files: readonly ModelFile[]
}

export type ModelState =
  | { status: 'ready' }
  | { status: 'missing' }
  | { status: 'downloading'; receivedBytes: number; totalBytes: number }
  | { status: 'failed'; error: string; failedAt: number }

type DownloadState = {
  running: Promise<void> | null
  receivedBytes: number
  failure: { error: string; failedAt: number } | null
}

/** A failed download isn't started again by a worker until this has passed. */
const RETRY_AFTER_MS = 15 * 60 * 1000

async function exists(path: string) {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

/**
 * Where a model lives and how it gets there: downloaded once into
 * `uploads/.models/<id>`, which Docker installations already keep on a
 * volume so the download survives updates, or read from the directory its
 * environment variable names.
 */
export function modelStore(
  spec: ModelSpec,
  logger: Pick<Logger, 'info' | 'warn'>
) {
  const totalBytes = spec.files.reduce((sum, file) => sum + file.bytes, 0)

  // Route bundles each load their own copy of this module; they share one
  // download.
  const stateKey = Symbol.for(`flare.models.${spec.id}`)
  const processState = globalThis as typeof globalThis & {
    [key: symbol]: DownloadState | undefined
  }
  const download: DownloadState = (processState[stateKey] ??= {
    running: null,
    receivedBytes: 0,
    failure: null,
  })

  function directory() {
    const configured = process.env[spec.directoryEnv]?.trim()
    if (configured) return { path: configured, provided: true }
    return {
      path: join(
        /* turbopackIgnore: true */ process.cwd(),
        'uploads',
        '.models',
        spec.id
      ),
      provided: false,
    }
  }

  /** Whether every file is in place. A file is only there once checked. */
  async function present(path = directory().path) {
    for (const file of spec.files)
      if (!(await exists(join(path, file.name)))) return false
    return true
  }

  async function state(): Promise<ModelState> {
    if (download.running)
      return {
        status: 'downloading',
        receivedBytes: download.receivedBytes,
        totalBytes,
      }
    if (await present()) return { status: 'ready' }
    if (download.failure) return { status: 'failed', ...download.failure }
    return { status: 'missing' }
  }

  async function fetchFile(path: string, file: ModelFile) {
    const target = join(path, file.name)
    if (await exists(target)) {
      download.receivedBytes += file.bytes
      return
    }
    // Replicas sharing the directory each write their own partial file;
    // containers often share a PID, so the name is random.
    const partial = `${target}.${randomUUID()}.partial`
    const response = await fetch(
      `https://huggingface.co/${file.repository}/resolve/${file.revision}/${file.remote}`,
      { redirect: 'follow', signal: AbortSignal.timeout(30 * 60 * 1000) }
    )
    if (!response.ok || !response.body)
      throw new Error(`${file.name}: download answered ${response.status}`)
    const hash = createHash('sha256')
    let size = 0
    const counter = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        size += chunk.length
        if (size > file.bytes) {
          done(new Error(`${file.name}: larger than expected`))
          return
        }
        download.receivedBytes += chunk.length
        hash.update(chunk)
        done(null, chunk)
      },
    })
    try {
      await pipeline(
        Readable.fromWeb(
          response.body as unknown as import('stream/web').ReadableStream
        ),
        counter,
        createWriteStream(partial)
      )
      if (size !== file.bytes || hash.digest('hex') !== file.sha256)
        throw new Error(`${file.name}: checksum does not match`)
      await rename(partial, target)
    } catch (error) {
      await rm(partial, { force: true })
      throw error
    }
  }

  /**
   * Downloads the model when it isn't there yet. Concurrent callers share
   * one download. Resolves once every file is in place and checked; rejects
   * when the download fails, or when the environment variable names a
   * directory without the files.
   */
  function ensure(): Promise<void> {
    if (download.running) return download.running
    const run = (async () => {
      const { path, provided } = directory()
      if (await present(path)) return
      if (provided)
        throw new Error(
          `${spec.directoryEnv} does not hold every ${spec.purpose} model file`
        )
      await mkdir(path, { recursive: true })
      download.receivedBytes = 0
      logger.info(`Downloading the ${spec.purpose} model`, {
        model: spec.name,
        bytes: totalBytes,
      })
      for (const file of spec.files) await fetchFile(path, file)
      logger.info(`The ${spec.purpose} model is ready`, { model: spec.name })
    })()
    download.running = run
      .then(() => {
        download.failure = null
      })
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error)
        download.failure = { error: message, failedAt: Date.now() }
        logger.warn(`The ${spec.purpose} model is unavailable`, {
          error: message,
        })
        throw error
      })
      .finally(() => {
        download.running = null
      })
    return download.running
  }

  /** Whether a worker should try a download now, after any recent failure. */
  function mayStart() {
    return (
      !download.failure ||
      Date.now() - download.failure.failedAt > RETRY_AFTER_MS
    )
  }

  return { totalBytes, directory, present, state, ensure, mayStart }
}
