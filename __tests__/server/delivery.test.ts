import {
  type PortConnection,
  STALL_MS,
  createDeliveryWatch,
  openConnections,
  readOpenConnections,
  untilDelivered,
} from '@/server/delivery'
import { describe, expect, it } from 'vitest'

// Lines read from a Linux machine while Bun served a download on port 6447
// (0x192F) on `::` and on port 6448 (0x1930) on 0.0.0.0, before and after
// `server.stop(false)`: the listening sockets, a connection sending (01),
// one Flare has closed with bytes still unacknowledged (04, FIN_WAIT1), one
// whose bytes have all arrived (05, FIN_WAIT2), finished ones (06,
// TIME_WAIT), the client's own sockets, whose remote port is Flare's, and
// another port.
const TCP6 = `  sl  local_address                         remote_address                        st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode
   1: 00000000000000000000000000000000:192F 00000000000000000000000000000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 8046808 1 0000000000000000 100 0 0 10 0
   3: 0000000000000000FFFF00000100007F:192F 0000000000000000FFFF00000100007F:CBC4 04 00182A5B:00000000 01:00000002 00000000     0        0 0 2 0000000000000000 21 4 31 35 33
   4: 0000000000000000FFFF00000100007F:192F 0000000000000000FFFF00000100007F:B1C2 06 00000000:00000000 03:00001177 00000000     0        0 0 3 0000000000000000
   5: 0000000000000000FFFF00000100007F:192F 0000000000000000FFFF00000100007F:A858 01 003A12C9:00000000 04:0000000B 00000000  1000        0 8046843 2 0000000000000000 20 4 31 25 23
   6: 0000000000000000FFFF00000100007F:192F 0000000000000000FFFF00000100007F:D0E0 05 00000000:00000000 03:0000176F 00000000     0        0 0 3 0000000000000000
   7: 00000000000000000000000000000000:0BB8 00000000000000000000000000000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 8046900 1 0000000000000000 100 0 0 10 0
`

const TCP = `  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode
   1: 00000000:1930 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 8046838 1 0000000000000000 100 0 0 10 0
  11: 0100007F:8D44 0100007F:1930 01 00000000:00017080 02:000016D9 00000000  1000        0 8041151 2 0000000000000000 20 8 0 10 -1
  26: 0100007F:1930 0100007F:8D44 01 003DE580:00000000 04:00000011 00000000  1000        0 8046845 2 0000000000000000 20 4 31 10 -1
  27: 0100007F:A858 0100007F:192F 01 00000000:0043CEE2 02:000016D9 00000000  1000        0 8045897 2 0000000000000000 20 8 0 10 -1
  51: 0100007F:1930 0100007F:D5A6 04 00259AEB:00000000 01:00000014 00000000     0        0 0 2 0000000000000000 20 4 31 16 22
  52: 0100007F:1930 0100007F:D5A8 06 00000000:00000000 03:00001194 00000000     0        0 0 3 0000000000000000
`

const missing = () =>
  Promise.reject(
    Object.assign(new Error('ENOENT: no such file or directory'), {
      code: 'ENOENT',
    })
  )

describe('openConnections', () => {
  it('lists the connections on the port in /proc/net/tcp6 that are still open', () => {
    expect(openConnections(TCP6, 0x192f)).toEqual([
      { state: 0x04, unacknowledged: 0x182a5b },
      { state: 0x01, unacknowledged: 0x3a12c9 },
      { state: 0x05, unacknowledged: 0 },
    ])
  })

  it('reads /proc/net/tcp the same way and skips the client side of each connection', () => {
    expect(openConnections(TCP, 0x1930)).toEqual([
      { state: 0x01, unacknowledged: 0x3de580 },
      { state: 0x04, unacknowledged: 0x259aeb },
    ])
  })

  it('finds nothing for a port with only a listening socket or none', () => {
    expect(openConnections(TCP6, 3000)).toEqual([])
    expect(openConnections(TCP, 3000)).toEqual([])
    expect(openConnections('', 3000)).toEqual([])
  })
})

describe('readOpenConnections', () => {
  it('reads both tables', async () => {
    const tables: Record<string, string> = {
      '/proc/net/tcp6': TCP6,
      '/proc/net/tcp': TCP.replaceAll(':1930 ', ':192F '),
    }
    const connections = await readOpenConnections(0x192f, async (path) => {
      if (!(path in tables)) throw new Error(`unexpected ${path}`)
      return tables[path]
    })
    expect(connections).toHaveLength(5)
  })

  it('reads the one table a system without IPv6 has', async () => {
    const connections = await readOpenConnections(0x1930, (path) =>
      path === '/proc/net/tcp' ? Promise.resolve(TCP) : missing()
    )
    expect(connections).toEqual([
      { state: 0x01, unacknowledged: 0x3de580 },
      { state: 0x04, unacknowledged: 0x259aeb },
    ])
  })

  it('answers null where neither table exists, as outside Linux', async () => {
    expect(await readOpenConnections(3000, missing)).toBeNull()
  })
})

const sending = (bytes: number): PortConnection => ({
  state: 0x04,
  unacknowledged: bytes,
})
const acknowledged: PortConnection = { state: 0x05, unacknowledged: 0 }

describe('createDeliveryWatch', () => {
  it('is over once no connection is open', () => {
    const watch = createDeliveryWatch(1000)
    expect(watch([], 0)).toBe('delivered')
    expect(watch([sending(10)], 0)).toBe('waiting')
    expect(watch([], 5000)).toBe('delivered')
  })

  it('keeps waiting while the unacknowledged bytes go down', () => {
    const watch = createDeliveryWatch(1000)
    expect(watch([sending(4_000_000)], 0)).toBe('waiting')
    expect(watch([sending(3_000_000)], 900)).toBe('waiting')
    expect(watch([sending(2_000_000)], 1800)).toBe('waiting')
    expect(watch([sending(1)], 2700)).toBe('waiting')
  })

  it('stalls once nothing has moved for the interval', () => {
    const watch = createDeliveryWatch(1000)
    expect(watch([sending(2_000_000)], 0)).toBe('waiting')
    expect(watch([sending(2_000_000)], 999)).toBe('waiting')
    expect(watch([sending(2_000_000)], 1000)).toBe('stalled')
  })

  it('counts a connection closing as movement', () => {
    const watch = createDeliveryWatch(1000)
    expect(watch([acknowledged, acknowledged], 0)).toBe('waiting')
    expect(watch([acknowledged], 900)).toBe('waiting')
    expect(watch([acknowledged], 1800)).toBe('waiting')
    expect(watch([acknowledged], 1900)).toBe('stalled')
  })

  it('waits for the other end to close after every byte is acknowledged', () => {
    const watch = createDeliveryWatch(1000)
    expect(watch([sending(500)], 0)).toBe('waiting')
    expect(watch([acknowledged], 100)).toBe('waiting')
    expect(watch([acknowledged], 1099)).toBe('waiting')
    expect(watch([acknowledged], 1100)).toBe('stalled')
  })

  it('takes only a new low as movement', () => {
    const watch = createDeliveryWatch(1000)
    expect(watch([sending(2000)], 0)).toBe('waiting')
    expect(watch([sending(3000)], 600)).toBe('waiting')
    expect(watch([sending(2000)], 1000)).toBe('stalled')
  })

  it('stalls after five seconds by default', () => {
    const watch = createDeliveryWatch()
    expect(watch([sending(1)], 0)).toBe('waiting')
    expect(watch([sending(1)], STALL_MS - 1)).toBe('waiting')
    expect(watch([sending(1)], STALL_MS)).toBe('stalled')
  })
})

describe('untilDelivered', () => {
  // Readings in turn, 100 ms apart on a clock of its own.
  function readings(...steps: (PortConnection[] | null)[]) {
    let index = 0
    let clock = 0
    return {
      read: async () => steps[Math.min(index++, steps.length - 1)],
      now: () => (clock += 100),
      reads: () => index,
    }
  }

  it('returns at once where the system lists no sockets', async () => {
    const source = readings(null)
    expect(await untilDelivered(3000, { ...source, pollMs: 0 })).toEqual({
      verdict: 'unsupported',
      connections: [],
    })
    expect(source.reads()).toBe(1)
  })

  it('returns once the last connection has closed', async () => {
    const source = readings(
      [sending(3_000_000), acknowledged],
      [sending(1_000_000), acknowledged],
      [acknowledged],
      []
    )
    const result = await untilDelivered(3000, { ...source, pollMs: 0 })
    expect(result).toEqual({ verdict: 'delivered', connections: [] })
    expect(source.reads()).toBe(4)
  })

  it('gives up on a client that stops reading', async () => {
    const source = readings([sending(1_900_000)])
    const result = await untilDelivered(3000, {
      ...source,
      pollMs: 0,
      stallMs: 1000,
    })
    expect(result).toEqual({
      verdict: 'stalled',
      connections: [sending(1_900_000)],
    })
    expect(source.reads()).toBe(11)
  })
})
