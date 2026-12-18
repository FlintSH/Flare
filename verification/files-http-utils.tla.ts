/**
 * Formal verification of pure file/HTTP/size utilities directly imported from
 * Flare's production TypeScript modules:
 * - `lib/utils/size.ts` (`formatBytes`, `formatFileSize`, `bytesToMB`, `mbToBytes`)
 * - `lib/http/byte-range.ts` (`parseByteRange`)
 * - `lib/http/pagination.ts` (`pageWindow`)
 * - `lib/files/content-disposition.ts` (`contentDisposition`)
 */
import { contentDisposition } from '../lib/files/content-disposition'
import { parseByteRange } from '../lib/http/byte-range'
import { pageWindow } from '../lib/http/pagination'
import {
  bytesToMB,
  formatBytes,
  formatFileSize,
  mbToBytes,
} from '../lib/utils/size'

let lastSizeText = '0 B'
let lastRangeOk = true
let lastPageOk = true
let lastDispositionOk = true

const BYTE_CASES = {
  neg: -1,
  zero: 0,
  half: 0.5,
  one: 1,
  kb: 1024,
  mb: 1048576,
  huge: 1e20,
} as const

const MB_CASES = {
  neg: -1,
  zero: 0,
  tiny: 0.0005,
  one: 1,
  gb: 1024,
  pb: 1024 ** 4,
} as const

export const checkFormatBytes = (
  sizeCase: keyof typeof BYTE_CASES,
  decimals: -2 | 0 | 2 | 150
) => {
  lastSizeText = formatBytes(BYTE_CASES[sizeCase], decimals)
}

export const checkFormatFileSize = (
  mbCase: keyof typeof MB_CASES,
  decimals: -3 | 0 | 2 | 150
) => {
  lastSizeText = formatFileSize(MB_CASES[mbCase], decimals)
}

export const checkByteRange = (
  header:
    | ''
    | 'bytes=0-0'
    | 'bytes=0-10'
    | 'bytes=-1'
    | 'bytes=-0'
    | 'bytes=5-2'
    | 'bytes=10-',
  size: -1 | 0 | 1 | 5
) => {
  const result = parseByteRange(header, size)
  if (result && result !== 'unsatisfiable') {
    lastRangeOk =
      result.start >= 0 && result.end >= result.start && result.end < size
  } else {
    lastRangeOk = true
  }
}

export const checkPagination = (
  total: -5 | 0 | 1 | 25,
  page: -1 | 0 | 1 | 5,
  limit: -1 | 0 | 10 | 200
) => {
  const win = pageWindow(
    total,
    { page, limit },
    { defaultLimit: 10, maxLimit: 100 }
  )
  lastPageOk =
    win.page >= 1 &&
    win.pages >= 0 &&
    win.limit >= 1 &&
    win.limit <= 100 &&
    win.skip >= 0 &&
    win.skip === (win.page - 1) * win.limit &&
    (win.pages === 0 ? win.page === 1 : win.page <= win.pages)
}

export const checkDisposition = (
  name: '' | 'file.txt' | '../secret.txt' | 'a/b/c\r\n.txt',
  type: 'inline' | 'attachment'
) => {
  const header = contentDisposition(name, type)
  lastDispositionOk =
    header.startsWith(`${type}; filename="`) &&
    !header.includes('\r') &&
    !header.includes('\n') &&
    mbToBytes(bytesToMB(1024)) === 1024
}

export const sizeNeverUndefinedOrNaN = () =>
  !lastSizeText.includes('undefined') && !lastSizeText.includes('NaN')

export const rangeAlwaysValid = () => lastRangeOk
export const paginationAlwaysValid = () => lastPageOk
export const dispositionAlwaysSafe = () => lastDispositionOk
