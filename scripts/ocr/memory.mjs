import { readFileSync } from 'node:fs'
import { totalmem } from 'node:os'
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
 * The bytes Flare and whatever runs beside it have to fit in. Each cgroup
 * around the process can limit its memory and swap independently.
 */
export function memoryLimit() {
  // Zero means the runtime found no limit.
  let memory = Math.min(totalmem(), process.constrainedMemory() || Infinity)
  const swap = []
  let folder = read('/proc/self/cgroup', /^0::(\/.*)$/m)
  while (folder) {
    const path = join('/sys/fs/cgroup', folder)
    const ram = read(join(path, 'memory.max'), /^(\d+)/)
    if (ram) memory = Math.min(memory, Number(ram))
    const limit = read(join(path, 'memory.swap.max'), /^(max|\d+)/)
    if (limit) swap.push(limit === 'max' ? Infinity : Number(limit))
    folder = folder === '/' ? undefined : dirname(folder)
  }
  // Count no swap where nothing says how much may be used, as on cgroup v1.
  if (!swap.length) return memory
  const machine = Number(read('/proc/meminfo', /^SwapTotal:\s+(\d+)/m) ?? 0)
  return memory + Math.min(machine * 1024, ...swap)
}
