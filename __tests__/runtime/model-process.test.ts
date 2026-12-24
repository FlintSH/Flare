import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

import { modelProcess } from '@/lib/runtime/model-process'

const slowModel = () =>
  join(process.cwd(), '__tests__', 'fixtures', 'slow-model.mjs')

describe('a model process', () => {
  it('lets a stopped process exit without failing its replacement’s work', async () => {
    const model = modelProcess({
      name: 'Test model',
      script: slowModel,
      args: () => [],
      idleMs: 60_000,
      requestMs: 1000,
      logger: { debug: () => {} },
    })
    // Runs past the limit: the process is told to stop, and takes 400 ms.
    await expect(model.request({ hang: true })).rejects.toThrow(
      'Test model took too long'
    )
    // A new process takes this while the old one is still on its way out.
    // It answers after the old one has exited.
    await expect(
      model.request<string>({ value: 'answer', delay: 600 })
    ).resolves.toBe('answer')
  })

  it('stops a process that never gets ready, and starts another', async () => {
    let silent = true
    const model = modelProcess({
      name: 'Test model',
      script: slowModel,
      args: () => (silent ? ['--silent'] : []),
      idleMs: 60_000,
      requestMs: 500,
      logger: { debug: () => {} },
    })
    await expect(model.request({ value: 'lost' })).rejects.toThrow(
      'Test model did not start'
    )
    silent = false
    await expect(model.request<string>({ value: 'answer' })).resolves.toBe(
      'answer'
    )
  })

  it('stops when idle, and starts again for the next request', async () => {
    const model = modelProcess({
      name: 'Test model',
      script: slowModel,
      args: () => [],
      idleMs: 100,
      requestMs: 5000,
      logger: { debug: () => {} },
    })
    const first = await model.request<number>({ pid: true })
    await vi.waitFor(() => expect(() => process.kill(first, 0)).toThrow(), {
      timeout: 5000,
    })
    expect(await model.request<number>({ pid: true })).not.toBe(first)
  })

  it('started ahead of work takes the first request, and stops when none comes', async () => {
    let starts = 0
    const model = modelProcess({
      name: 'Test model',
      script: slowModel,
      args: () => {
        starts++
        return []
      },
      idleMs: 100,
      requestMs: 5000,
      logger: { debug: () => {} },
    })
    model.prepare()
    model.prepare()
    await expect(model.request<string>({ value: 'answer' })).resolves.toBe(
      'answer'
    )
    expect(starts).toBe(1)
    // The second process gets no work, so a third means it stopped by itself.
    // Looks less often than the idle time, which every look starts again.
    const startedTwiceMore = () => {
      model.prepare()
      expect(starts).toBe(3)
    }
    await vi.waitFor(startedTwiceMore, { interval: 400, timeout: 5000 })
  })

  it('that cannot start ahead of work is started again by the next request', async () => {
    let script = 'missing.mjs'
    const model = modelProcess({
      name: 'Test model',
      script: () => script,
      args: () => [],
      idleMs: 60_000,
      requestMs: 5000,
      logger: { debug: () => {} },
    })
    model.prepare()
    await expect(model.request({ value: 'lost' })).rejects.toThrow('exited')
    script = slowModel()
    await expect(model.request<string>({ value: 'answer' })).resolves.toBe(
      'answer'
    )
  })
})
