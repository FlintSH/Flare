import { readFileSync } from 'node:fs'

/** The number a system file gives; Infinity when it gives none. */
function number(path, pattern) {
  try {
    return Number(pattern.exec(readFileSync(path, 'utf8'))?.[1] ?? Infinity)
  } catch {
    return Infinity
  }
}

/**
 * The bytes Flare and whatever runs beside it have to fit in: the container's
 * limit or the machine's memory, and the swap either may use.
 */
export function memoryLimit() {
  const swap = Math.min(
    number('/proc/meminfo', /^SwapTotal:\s+(\d+)/m) * 1024,
    number('/sys/fs/cgroup/memory.swap.max', /^(\d+)/)
  )
  return process.constrainedMemory() + swap
}
