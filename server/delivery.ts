/**
 * The wait between the server's stop and Flare's exit, until each answer has
 * reached the other end of its connection.
 *
 * Bun's `server.stop()` can resolve as soon as the last bytes of every answer
 * are in the kernel's send queue. When Flare is a container's PID 1, its exit
 * takes down the container's network, and what those queues still hold is
 * lost: the end of a download at `docker stop`. A proxy that Docker stops
 * with the container, as it does the one for a port published on
 * `127.0.0.1`, also drops what it has received but not yet passed on. So
 * Flare waits until the other end has closed each connection too, as a
 * client does once it has read the whole answer.
 */
import { readFile } from 'node:fs/promises'

/**
 * A TCP connection on Flare's port, as `/proc/net/tcp6` and `/proc/net/tcp`
 * list it.
 */
export interface PortConnection {
  /** The kernel's state: 1 established, 4 FIN_WAIT1, 5 FIN_WAIT2 and so on. */
  state: number
  /** Bytes Flare has sent that the other end hasn't acknowledged yet. */
  unacknowledged: number
}

/** Where Linux lists the TCP sockets of the process's network namespace. */
export const TCP_TABLES = ['/proc/net/tcp6', '/proc/net/tcp'] as const

const TCP_LISTEN = 0x0a
const TCP_TIME_WAIT = 0x06
const TCP_CLOSE = 0x07

/**
 * The connections in one of the tables whose local port is `port` and that
 * neither end has finished with. A listening socket and one in TIME_WAIT or
 * CLOSE have nothing left to deliver.
 */
export function openConnections(table: string, port: number) {
  const connections: PortConnection[] = []
  for (const line of table.split('\n')) {
    // sl, local_address, rem_address, st, tx_queue:rx_queue, ...
    const [, local, , state, queues] = line.trim().split(/\s+/)
    const localPort = Number.parseInt(local?.split(':')[1] ?? '', 16)
    const code = Number.parseInt(state ?? '', 16)
    const unacknowledged = Number.parseInt(queues?.split(':')[0] ?? '', 16)
    if (
      localPort !== port ||
      Number.isNaN(code) ||
      Number.isNaN(unacknowledged)
    )
      continue
    if (code === TCP_LISTEN || code === TCP_TIME_WAIT || code === TCP_CLOSE)
      continue
    connections.push({ state: code, unacknowledged })
  }
  return connections
}

/**
 * The connections still open on `port`, from every table this system has;
 * `null` where it has none, as outside Linux.
 */
export async function readOpenConnections(
  port: number,
  read: (path: string) => Promise<string> = (path) => readFile(path, 'utf8')
): Promise<PortConnection[] | null> {
  let found = false
  const connections: PortConnection[] = []
  for (const path of TCP_TABLES) {
    let table: string
    try {
      table = await read(path)
    } catch {
      continue
    }
    found = true
    connections.push(...openConnections(table, port))
  }
  return found ? connections : null
}

/** What a reading of the connections means for the wait. */
export type DeliveryVerdict = 'delivered' | 'waiting' | 'stalled'

/**
 * How long the wait goes on while nothing moves: no connection closes and the
 * bytes waiting for an acknowledgement reach no new low. Measured on GitHub's
 * runners during `docker stop`: `curl --limit-rate` reads in bursts and leaves
 * the queue unchanged for up to 0.98 seconds, and once every byte had reached
 * Docker's proxy for a port published on `127.0.0.1`, the client closed up to
 * 1.0 second later at 4 MiB/s and 4.3 seconds later at 1 MiB/s. Slower clients
 * behind that proxy took longer (14.3 seconds at 256 KiB/s) and can lose what
 * it still holds, but a longer wait would let a client that stops reading
 * outlast Docker's 10 second stop timeout.
 */
export const STALL_MS = 5000

/** How often the connections are read while waiting. */
export const POLL_MS = 100

/**
 * Judges successive readings of the open connections. The wait is over once
 * none is left, and stalls once `stallMs` pass without fewer connections or
 * fewer unacknowledged bytes than at any reading before.
 */
export function createDeliveryWatch(stallMs = STALL_MS) {
  let fewestConnections = Number.POSITIVE_INFINITY
  let fewestBytes = Number.POSITIVE_INFINITY
  let movedAt = 0
  return (connections: PortConnection[], now: number): DeliveryVerdict => {
    if (connections.length === 0) return 'delivered'
    const bytes = connections.reduce(
      (total, connection) => total + connection.unacknowledged,
      0
    )
    if (connections.length < fewestConnections || bytes < fewestBytes) {
      fewestConnections = Math.min(fewestConnections, connections.length)
      fewestBytes = Math.min(fewestBytes, bytes)
      movedAt = now
    }
    return now - movedAt >= stallMs ? 'stalled' : 'waiting'
  }
}

/** How the wait for delivery ended, with what was left when it did. */
export interface DeliveryResult {
  verdict: DeliveryVerdict | 'unsupported'
  connections: PortConnection[]
}

/**
 * Waits until no connection on `port` is open, or until nothing has moved
 * for `stallMs`. Returns at once where the system lists no TCP sockets.
 */
export async function untilDelivered(
  port: number,
  {
    stallMs = STALL_MS,
    pollMs = POLL_MS,
    read = readOpenConnections,
    now = () => performance.now(),
    onWaiting,
  }: {
    stallMs?: number
    pollMs?: number
    read?: (port: number) => Promise<PortConnection[] | null>
    now?: () => number
    /** Called once, with the connections open when the wait begins. */
    onWaiting?: (connections: PortConnection[]) => void
  } = {}
): Promise<DeliveryResult> {
  const watch = createDeliveryWatch(stallMs)
  for (let first = true; ; first = false) {
    const connections = await read(port)
    if (!connections) return { verdict: 'unsupported', connections: [] }
    const verdict = watch(connections, now())
    if (verdict !== 'waiting') return { verdict, connections }
    if (first) onWaiting?.(connections)
    await new Promise((resolve) => setTimeout(resolve, pollMs))
  }
}
