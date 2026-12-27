import { afterEach, describe, expect, it, vi } from 'vitest'

import { memoryLimit } from '../../scripts/ocr/memory.mjs'

const files = vi.hoisted(() => new Map<string, string>())
vi.mock('node:os', () => ({ totalmem: () => 4096 * 1024 ** 2 }))
vi.mock('node:fs', () => ({
  readFileSync: (path: string) => {
    const text = files.get(path)
    if (text === undefined) throw new Error('ENOENT')
    return text
  },
}))

const MB = 1024 ** 2

/** 512 MB of memory on a machine with 2 GB of swap. */
function limitWith(cgroup: string, swapMax: Record<string, string> = {}) {
  vi.spyOn(process, 'constrainedMemory').mockReturnValue(512 * MB)
  files.set('/proc/meminfo', 'MemTotal: 8000000 kB\nSwapTotal: 2097152 kB\n')
  files.set('/proc/self/cgroup', cgroup)
  for (const [folder, limit] of Object.entries(swapMax))
    files.set(`/sys/fs/cgroup${folder}/memory.swap.max`, `${limit}\n`)
  return memoryLimit() / MB
}

afterEach(() => {
  files.clear()
  vi.restoreAllMocks()
})

describe('the memory OCR has to fit in', () => {
  it('uses the machine’s memory when the runtime reports no limit', () => {
    vi.spyOn(process, 'constrainedMemory').mockReturnValue(0)
    expect(memoryLimit() / MB).toBe(4096)
  })

  it('never counts more RAM than the machine has', () => {
    vi.spyOn(process, 'constrainedMemory').mockReturnValue(8192 * MB)
    expect(memoryLimit() / MB).toBe(4096)
  })

  it('honours a parent cgroup’s memory limit even if the service has none', () => {
    vi.spyOn(process, 'constrainedMemory').mockReturnValue(4096 * MB)
    files.set('/proc/self/cgroup', '0::/system.slice/flare.service\n')
    files.set('/sys/fs/cgroup/system.slice/flare.service/memory.max', 'max')
    files.set('/sys/fs/cgroup/system.slice/memory.max', String(512 * MB))
    expect(memoryLimit() / MB).toBe(512)
  })

  it('counts the swap a container may use', () => {
    expect(limitWith('0::/\n', { '': '0' })).toBe(512)
    expect(limitWith('0::/\n', { '': String(512 * MB) })).toBe(1024)
    expect(limitWith('0::/\n', { '': 'max' })).toBe(2560)
  })

  it('follows a service to its own limit and those around it', () => {
    const service = '0::/system.slice/flare.service\n'
    const own = '/system.slice/flare.service'
    expect(limitWith(service, { [own]: '0', '/system.slice': 'max' })).toBe(512)
    expect(limitWith(service, { [own]: 'max', '/system.slice': '0' })).toBe(512)
    expect(limitWith(service, { [own]: 'max', '/system.slice': 'max' })).toBe(
      2560
    )
  })

  it('counts no swap where nothing says how much may be used', () => {
    expect(limitWith('9:memory:/docker/1\n0::/docker/1\n')).toBe(512)
    files.delete('/proc/self/cgroup')
    expect(memoryLimit() / MB).toBe(512)
  })
})
