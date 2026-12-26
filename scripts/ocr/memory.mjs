import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

/** What the first group of `pattern` matches in a system file, if anything. */
function read(path, pattern) {
  try {
    return pattern.exec(readFileSync(path, 'utf8'))?.[1]
  } catch {
    return undefined
  }
}

/**
 * The swap this process may use: the machine's, or less when its cgroup or
 * one around it has a limit. None where nothing says, as with cgroup v1:
 * finding a little less text beats finding none.
 */
function usableSwap() {
  const limits = []
  let folder = read('/proc/self/cgroup', /^0::(\/.*)$/m)
  while (folder) {
    const path = join('/sys/fs/cgroup', folder, 'memory.swap.max')
    const limit = read(path, /^(max|\d+)/)
    if (limit) limits.push(limit === 'max' ? Infinity : Number(limit))
    folder = folder === '/' ? undefined : dirname(folder)
  }
  if (!limits.length) return 0
  const machine = Number(read('/proc/meminfo', /^SwapTotal:\s+(\d+)/m) ?? 0)
  return Math.min(machine * 1024, ...limits)
}

/**
 * The bytes Flare and whatever runs beside it have to fit in: the container's
 * limit or the machine's memory, and the swap either may use.
 */
export function memoryLimit() {
  return process.constrainedMemory() + usableSwap()
}
