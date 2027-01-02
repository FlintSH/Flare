import { Transform, type TransformCallback } from 'node:stream'

import { HttpError } from '@/lib/http/errors'
import type { StorageProvider } from '@/lib/storage'
import type { StoredEdit } from '@/lib/storage/types'

import { type Step, findLocation } from './scan'

/** Whether the uploader wants it gone. Only asked once a location is found. */
type Wanted = () => Promise<boolean>

/**
 * Takes the location out of a file on its way to storage. `complete` is false
 * when the file has to be looked through again once it is stored, because its
 * index came after what it points at.
 */
export class LocationFilter extends Transform {
  complete = true
  private readonly scan = findLocation()
  private step: Step | null = this.scan.next().value as Step
  private held: Buffer[] = []
  private heldBytes = 0
  /** Where in the file the held bytes start. */
  private from = 0
  private answer?: Promise<boolean>

  constructor(private readonly wanted: Wanted) {
    super()
  }

  _transform(chunk: Buffer, _encoding: string, done: TransformCallback) {
    if (!this.step) return done(null, chunk)
    this.held.push(chunk)
    this.heldBytes += chunk.length
    this.advance(false).then(() => done(), done)
  }

  _flush(done: TransformCallback) {
    this.advance(true).then(() => done(), done)
  }

  private async advance(ended: boolean) {
    while (this.step) {
      const { at } = this.step
      if (at < this.from) {
        this.complete = false
        this.step = null
        break
      }
      if ('bytes' in this.step) {
        if (!(await (this.answer ??= this.wanted()))) {
          this.step = null
          break
        }
        this.step.bytes.copy(this.joined(), at - this.from)
        this.next(Buffer.alloc(0))
        continue
      }
      this.release(at - this.from)
      const { length } = this.step
      const here = at === this.from ? this.heldBytes : 0
      if (here < length && !ended) return
      this.next(here ? this.joined().subarray(0, length) : Buffer.alloc(0))
    }
    this.release(this.heldBytes)
  }

  private next(bytes: Buffer) {
    const { value, done } = this.scan.next(bytes)
    this.step = done ? null : (value as Step)
  }

  private joined() {
    if (this.held.length !== 1) this.held = [Buffer.concat(this.held)]
    return this.held[0]
  }

  /** Passes on held bytes the scan is done with. */
  private release(count: number) {
    while (count > 0 && this.held.length) {
      const first = this.held[0]
      const part = first.subarray(0, count)
      if (part.length === first.length) this.held.shift()
      else this.held[0] = first.subarray(part.length)
      count -= part.length
      this.heldBytes -= part.length
      this.from += part.length
      this.push(part)
    }
  }
}

/** Reading on is quicker than asking storage for a later range. */
const READ_ON = 1024 * 1024
/**
 * Changes wait for the end of the file, and each takes a few of the parts that
 * S3 allows. Cameras write a location once or twice.
 */
const MAX_EDITS = 2000

/** Takes the location out of a file that is already stored. */
export async function removeStoredLocation(
  storage: StorageProvider,
  file: { filePath: string; mimeType: string; size: number },
  wanted: Wanted,
  signal?: AbortSignal
) {
  const { filePath, mimeType, size } = file
  let chunks: AsyncIterator<Buffer> | undefined
  let held: Buffer = Buffer.alloc(0)
  let from = 0

  const read = async (at: number, length: number) => {
    const end = Math.min(at + length, size)
    if (at >= end) return Buffer.alloc(0)
    if (!chunks || at < from || at > from + held.length + READ_ON) {
      await chunks?.return?.()
      const stream = await storage.getFileStream(
        filePath,
        { start: at, end: size - 1 },
        signal
      )
      chunks = stream[Symbol.asyncIterator]()
      held = Buffer.alloc(0)
      from = at
    }
    if (at >= from && end <= from + held.length)
      return held.subarray(at - from, end - from)
    const parts = [held]
    let reached = from + held.length
    while (reached < end) {
      const { value, done } = await chunks.next()
      if (done) throw new Error('The stored file ended early')
      reached += value.length
      // Nothing before `at` is needed again.
      if (reached > at) parts.push(value)
      else {
        parts.length = 0
        from = reached
      }
    }
    held = Buffer.concat(parts).subarray(at - from)
    from = at
    return held.subarray(0, length)
  }

  const edits: StoredEdit[] = []
  try {
    const scan = findLocation()
    let next = scan.next()
    while (!next.done) {
      const step = next.value
      if ('bytes' in step) {
        if (!edits.length && !(await wanted())) return
        if (edits.push(step) > MAX_EDITS)
          throw new HttpError(
            400,
            'Flare couldn’t take the location out of this file.'
          )
        next = scan.next(Buffer.alloc(0))
      } else next = scan.next(await read(step.at, step.length))
    }
  } finally {
    await chunks?.return?.()
  }
  if (edits.length)
    await storage.overwrite(filePath, { mimeType, size, edits }, signal)
}
