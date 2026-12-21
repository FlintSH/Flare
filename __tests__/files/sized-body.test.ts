import { Readable } from 'node:stream'
import { setTimeout as sleep } from 'node:timers/promises'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  SIZED_BODY_BUDGET,
  SIZED_BODY_BYTES,
  type SizedBodyReservation,
  readSizedBody,
  reserveSizedBody,
  sizedBodyBytesHeld,
} from '@/lib/files/sized-body'
import { withRequestContext } from '@/lib/runtime/request-scope'

function bytes(length: number) {
  const data = Buffer.alloc(length)
  for (let index = 0; index < length; index++) data[index] = index % 251
  return data
}

/** A byte stream that sends `chunks`, waiting `gapMs` before each. */
function paced(chunks: Buffer[], gapMs = 0) {
  return Readable.from(
    (async function* () {
      for (const chunk of chunks) {
        if (gapMs) await sleep(gapMs)
        yield chunk
      }
    })(),
    { objectMode: false }
  )
}

/** A stream that never sends anything. */
const silent = () => new Readable({ read() {} })

describe('reading a body into memory', () => {
  it('reads exactly the expected bytes into one ArrayBuffer', async () => {
    const data = bytes(300_000)
    const stream = paced([data.subarray(0, 100_000), data.subarray(100_000)])
    const body = await readSizedBody(stream, data.length, { idleMs: 1000 })
    expect(body).toBeInstanceOf(ArrayBuffer)
    expect(Buffer.from(body!).equals(data)).toBe(true)
    expect(stream.destroyed).toBe(true)

    const empty = await readSizedBody(paced([]), 0, { idleMs: 1000 })
    expect(empty?.byteLength).toBe(0)
  })

  it('fails on a body that ends early or runs long', async () => {
    await expect(
      readSizedBody(paced([bytes(10)]), 11, { idleMs: 1000 })
    ).rejects.toThrow('Storage sent 10 of 11 expected bytes')
    const long = paced([bytes(6), bytes(6)])
    await expect(readSizedBody(long, 11, { idleMs: 1000 })).rejects.toThrow(
      'Storage sent more than 11 expected bytes'
    )
    expect(long.destroyed).toBe(true)
  })

  it('fails on a storage error, a stall or an abort, and destroys the stream', async () => {
    const failing = new Readable({
      read() {
        this.destroy(new Error('connection reset'))
      },
    })
    await expect(readSizedBody(failing, 4, { idleMs: 1000 })).rejects.toThrow(
      'connection reset'
    )

    const stalled = silent()
    await expect(
      readSizedBody(stalled, 4, { idleMs: 30 })
    ).rejects.toMatchObject({ name: 'TimeoutError' })
    expect(stalled.destroyed).toBe(true)
    await expect(
      readSizedBody(silent(), 4, {
        idleMs: 30,
        stalled: () => new Error('storage went quiet'),
      })
    ).rejects.toThrow('storage went quiet')

    const controller = new AbortController()
    const left = silent()
    const reading = readSizedBody(left, 4, {
      idleMs: 1000,
      signal: controller.signal,
    })
    controller.abort(new Error('client left'))
    await expect(reading).rejects.toThrow('client left')
    expect(left.destroyed).toBe(true)
    await expect(
      readSizedBody(silent(), 4, { idleMs: 1000, signal: controller.signal })
    ).rejects.toThrow('client left')
  })

  it('counts progress from a decoder as activity', async () => {
    const stream = silent()
    const ticking = setInterval(() => stream.emit('progress'), 10)
    setTimeout(() => {
      stream.push(Buffer.from('done'))
      stream.push(null)
    }, 120)
    try {
      const body = await readSizedBody(stream, 4, {
        idleMs: 50,
        progress: 'progress',
      })
      expect(Buffer.from(body!).toString()).toBe('done')
    } finally {
      clearInterval(ticking)
    }
  })

  it('hands back a slow body, paused, with every byte in order', async () => {
    const data = bytes(4 * 65536)
    const parts = [0, 1, 2, 3].map((part) =>
      data.subarray(part * 65536, (part + 1) * 65536)
    )
    const stream = paced(parts, 40)
    const body = await readSizedBody(stream, data.length, {
      idleMs: 1000,
      waitMs: 100,
    })
    expect(body).toBeNull()
    expect(stream.destroyed).toBe(false)
    expect(stream.isPaused()).toBe(true)
    const sent: Buffer[] = []
    for await (const chunk of stream) sent.push(chunk as Buffer)
    expect(Buffer.concat(sent).equals(data)).toBe(true)
  })

  it('hands back only the bytes it read, not the whole buffer', async () => {
    const data = bytes(4 * 65536)
    const parts = [0, 1, 2, 3].map((part) =>
      data.subarray(part * 65536, (part + 1) * 65536)
    )
    const stream = paced(parts, 40)
    const unshift = vi.spyOn(stream, 'unshift')
    const body = await readSizedBody(stream, data.length, {
      idleMs: 1000,
      waitMs: 100,
    })
    expect(body).toBeNull()
    const [read] = unshift.mock.calls[0] as [Buffer]
    expect(read.length).toBeGreaterThanOrEqual(65536)
    expect(read.length).toBeLessThan(data.length)
    // The memory the stream keeps while a slow client reads it.
    expect(read.buffer.byteLength).toBe(read.length)
    stream.destroy()
  })
})

describe('the budget for bodies in memory', () => {
  afterEach(() => {
    expect(sizedBodyBytesHeld()).toBe(0)
  })

  it('takes bodies of up to 8 MiB while the process has room', () => {
    expect(reserveSizedBody(SIZED_BODY_BYTES + 1)).toBeNull()
    const rooms: SizedBodyReservation[] = []
    while (sizedBodyBytesHeld() + SIZED_BODY_BYTES <= SIZED_BODY_BUDGET)
      rooms.push(reserveSizedBody(SIZED_BODY_BYTES)!)
    expect(rooms).toHaveLength(SIZED_BODY_BUDGET / SIZED_BODY_BYTES)
    expect(reserveSizedBody(1)).toBeNull()

    rooms[0].release()
    rooms[0].release()
    expect(sizedBodyBytesHeld()).toBe(SIZED_BODY_BUDGET - SIZED_BODY_BYTES)
    const again = reserveSizedBody(SIZED_BODY_BYTES)
    expect(again).not.toBeNull()
    again!.release()
    for (const room of rooms) room.release()
  })

  it('holds a body until the server has sent it', async () => {
    let sent = false
    const room = withRequestContext(
      new Request('http://flare.test/owner/file/raw'),
      () => sent,
      () => reserveSizedBody(1024)
    )!
    room.holdUntilSent()
    await sleep(250)
    expect(sizedBodyBytesHeld()).toBe(1024)
    sent = true
    await vi.waitFor(() => expect(sizedBodyBytesHeld()).toBe(0), {
      timeout: 1000,
      interval: 20,
    })
    room.release()
  })

  it('gives a body back as soon as the server has sent it', async () => {
    let sent = false
    const room = withRequestContext(
      new Request('http://flare.test/owner/file/raw'),
      () => sent,
      () => reserveSizedBody(1024)
    )!
    room.holdUntilSent()
    // The server writes a small body before the event loop's next turn.
    sent = true
    await new Promise((resolve) => setImmediate(resolve))
    expect(sizedBodyBytesHeld()).toBe(0)
  })

  it('gives the room back at once when the server can’t tell', () => {
    reserveSizedBody(1024)!.holdUntilSent()
    expect(sizedBodyBytesHeld()).toBe(0)

    const broken = withRequestContext(
      new Request('http://flare.test/owner/file/raw'),
      () => {
        throw new Error('server stopped')
      },
      () => reserveSizedBody(1024)
    )!
    broken.holdUntilSent()
    expect(sizedBodyBytesHeld()).toBe(0)
  })
})
