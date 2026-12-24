import { readFile } from 'node:fs/promises'

import { loggers } from '@/lib/logger'

/**
 * How long the wait goes on while no connection closes and the bytes waiting
 * for an acknowledgement reach no new low. A slow client pauses for up to 4.3
 * seconds behind Docker's own proxy; a longer wait would let a client that
 * stops reading outlast Docker's 10 second stop timeout.
 */
export const STALL_MS = 5000
const POLL_MS = 100

// Neither end has anything left to deliver: TIME_WAIT, CLOSE and LISTEN.
const FINISHED_STATES = ['06', '07', '0A']

/**
 * The bytes the other end hasn't acknowledged yet on each connection to `port`
 * that is still open, from the text of `/proc/net/tcp` or `/proc/net/tcp6`.
 */
export function unacknowledgedBytes(table: string, port: number): number[] {
  return table.split('\n').flatMap((line) => {
    // sl, local_address, rem_address, st, tx_queue:rx_queue, ...
    const [, local, , state, queues] = line.trim().split(/\s+/)
    return parseInt(local?.split(':')[1] ?? '', 16) === port &&
      queues &&
      !FINISHED_STATES.includes(state)
      ? [parseInt(queues, 16)]
      : []
  })
}

const connections = (count: number) =>
  `${count} ${count === 1 ? 'connection' : 'connections'}`

/**
 * Waits until every client on `port` has read its answer and closed, or until
 * nothing has moved for `STALL_MS`. Bun's `server.stop()` can resolve while the
 * last bytes are still in the kernel's send queue, and the exit of a
 * container's PID 1 would drop them: the end of a download at `docker stop`.
 */
export async function untilDelivered(port: number): Promise<void> {
  let fewest = Infinity
  let fewestBytes = Infinity
  let movedAt = 0
  for (;;) {
    // Without IPv6 the first table is missing, outside Linux both are.
    const tables = await Promise.all(
      ['/proc/net/tcp6', '/proc/net/tcp'].map((path) =>
        readFile(path, 'utf8').catch(() => '')
      )
    )
    const open = tables.flatMap((table) => unacknowledgedBytes(table, port))
    if (!open.length) return
    if (fewest === Infinity)
      loggers.startup.info(`Waiting for ${connections(open.length)} to finish`)
    const bytes = open.reduce((total, unacknowledged) => total + unacknowledged)
    if (open.length < fewest || bytes < fewestBytes) movedAt = performance.now()
    fewest = Math.min(fewest, open.length)
    fewestBytes = Math.min(fewestBytes, bytes)
    if (performance.now() - movedAt >= STALL_MS) {
      loggers.startup.warn(
        `Stopped waiting after ${STALL_MS / 1000} seconds without progress: ${connections(open.length)} still open`
      )
      return
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_MS))
  }
}
