/**
 * `work`, or a rejection as soon as `signal` aborts: a volume that stopped
 * answering can hold a file system call forever.
 */
export function untilAborted<T>(
  work: Promise<T>,
  signal?: AbortSignal
): Promise<T> {
  if (!signal) return work
  let onAbort = () => {}
  return Promise.race([
    new Promise<never>((_, reject) => {
      onAbort = () => reject(signal.reason)
      if (signal.aborted) onAbort()
      else signal.addEventListener('abort', onAbort, { once: true })
    }),
    work,
  ]).finally(() => signal.removeEventListener('abort', onAbort))
}
