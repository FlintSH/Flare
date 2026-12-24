import { afterEach, describe, expect, it, vi } from 'vitest'

import { memoryLimit } from '../../scripts/ocr/memory.mjs'

const files = vi.hoisted(() => new Map<string, string>())
vi.mock('node:fs', () => ({
  readFileSync: (path: string) => {
    const text = files.get(path)
    if (text === undefined) throw new Error('ENOENT')
    return text
  },
}))

const MB = 1024 ** 2

function limitWith(memory: number, hostSwap?: number, swapMax?: string) {
  vi.spyOn(process, 'constrainedMemory').mockReturnValue(memory * MB)
  if (hostSwap !== undefined)
    files.set(
      '/proc/meminfo',
      `MemTotal:       8000000 kB\nSwapTotal:      ${hostSwap * 1024} kB\n`
    )
  if (swapMax !== undefined)
    files.set('/sys/fs/cgroup/memory.swap.max', `${swapMax}\n`)
  return memoryLimit() / MB
}

afterEach(() => {
  files.clear()
  vi.restoreAllMocks()
})

describe('the memory OCR has to fit in', () => {
  it('is what there is, with the swap a machine has', () => {
    expect(limitWith(480, 0)).toBe(480)
    expect(limitWith(480, 1024)).toBe(1504)
  })

  it('counts only the swap a container may use', () => {
    expect(limitWith(512, 2048, '0')).toBe(512)
    expect(limitWith(512, 2048, String(512 * MB))).toBe(1024)
    expect(limitWith(512, 0, String(512 * MB))).toBe(512)
    expect(limitWith(512, 2048, 'max')).toBe(2560)
  })

  it('never seems short where nothing says how much swap there is', () => {
    expect(limitWith(512)).toBe(Infinity)
  })
})
