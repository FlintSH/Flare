import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'

import { modelProcess } from '@/lib/runtime/model-process'

const fork = vi.hoisted(() => vi.fn())
vi.mock('node:child_process', () => ({ fork }))

/** Drive startup, replies and exit independently of the idle clock. */
function worker() {
  const child = Object.assign(new EventEmitter(), {
    send: vi.fn(),
    kill: vi.fn(),
  })
  fork.mockReturnValueOnce(child)
  return child
}

function model() {
  vi.useFakeTimers()
  return modelProcess({
    name: 'Test model',
    script: () => 'worker.mjs',
    args: () => [],
    idleMs: 60_000,
    requestMs: 120_000,
    logger: { debug: () => {} },
  })
}

describe('a model process at rest', () => {
  it('counts a full idle minute from the last concurrent reply', async () => {
    const process = model()
    const child = worker()
    const slow = process.request({})
    const fast = process.request({})
    child.emit('message', { ready: true })
    await vi.advanceTimersByTimeAsync(0)
    expect(child.send).toHaveBeenCalledTimes(2)
    child.emit('message', { id: 2, result: 'fast' })
    expect(await fast).toBe('fast')
    await vi.advanceTimersByTimeAsync(70_000)
    expect(child.kill).not.toHaveBeenCalled()
    child.emit('message', { id: 1, result: 'slow' })
    expect(await slow).toBe('slow')
    await vi.advanceTimersByTimeAsync(59_999)
    expect(child.kill).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(child.kill).toHaveBeenCalledOnce()
  })

  it('does not let a crashed worker’s idle timer interrupt a replacement starting up', async () => {
    const process = model()
    const first = worker()
    process.prepare()
    first.emit('message', { ready: true })
    await vi.advanceTimersByTimeAsync(59_000)
    first.emit('exit', 1, null)

    const next = worker()
    const answer = process.request({})
    // The first worker would have stopped here.
    await vi.advanceTimersByTimeAsync(1000)
    next.send.mockImplementation(({ id }) =>
      next.emit('message', { id, result: 'ready' })
    )
    next.emit('message', { ready: true })
    await expect(answer).resolves.toBe('ready')
    expect(next.kill).not.toHaveBeenCalled()
  })

  it('lets a replacement go idle while an old worker still has a request', async () => {
    const process = model()
    const first = worker()
    const hung = expect(process.request({})).rejects.toThrow('took too long')
    first.emit('message', { ready: true })
    await vi.advanceTimersByTimeAsync(110_000)
    const late = process.request({})
    await vi.advanceTimersByTimeAsync(10_000)
    await hung
    expect(first.kill).toHaveBeenCalledOnce()

    const next = worker()
    process.prepare()
    next.emit('message', { ready: true })
    await vi.advanceTimersByTimeAsync(60_000)
    first.emit('exit', null, 'SIGTERM')
    await expect(late).rejects.toThrow('exited')
    expect(next.kill).toHaveBeenCalledOnce()
  })
})
