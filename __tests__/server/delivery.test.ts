import { unacknowledgedBytes } from '@/server/delivery'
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

describe('unacknowledgedBytes', () => {
  it('lists the connections on the port in /proc/net/tcp6 that are still open', () => {
    expect(unacknowledgedBytes(TCP6, 0x192f)).toEqual([0x182a5b, 0x3a12c9, 0])
  })

  it('reads /proc/net/tcp the same way and skips the client side of each connection', () => {
    expect(unacknowledgedBytes(TCP, 0x1930)).toEqual([0x3de580, 0x259aeb])
  })

  it('finds nothing for a port with only a listening socket or none', () => {
    expect(unacknowledgedBytes(TCP6, 3000)).toEqual([])
    expect(unacknowledgedBytes(TCP, 3000)).toEqual([])
    expect(unacknowledgedBytes('', 3000)).toEqual([])
  })
})
