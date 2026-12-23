import { describe, expect, it } from 'vitest'

import {
  MAX_UPLOAD_PARTS,
  MIN_PART_BYTES,
  PROXY_MAX_PART_BYTES,
  PROXY_MAX_REQUEST_BYTES,
  partSizeFor,
} from '@/lib/uploads/part-size'

const MiB = 1024 * 1024
const GiB = 1024 * MiB

describe('the size of the parts a file is cut into', () => {
  const most = PROXY_MAX_PART_BYTES * MAX_UPLOAD_PARTS

  it.each([
    1,
    MIN_PART_BYTES,
    100 * MiB,
    100 * MiB + 1,
    GiB,
    GiB + 1,
    10 * GiB + 1,
    100 * GiB + 1,
    600 * GiB,
    600 * GiB + 1,
    most - 1,
    most,
  ])('fits what S3 and proxies take, for %d bytes', (size) => {
    const part = partSizeFor(size)!
    expect(part).toBeGreaterThanOrEqual(MIN_PART_BYTES)
    expect(part).toBeLessThanOrEqual(PROXY_MAX_PART_BYTES)
    expect(part % MiB).toBe(0)
    expect(Math.ceil(size / part)).toBeLessThanOrEqual(MAX_UPLOAD_PARTS)
  })

  it('leaves room in a request a proxy takes for what is around a part', () => {
    expect(PROXY_MAX_PART_BYTES).toBeLessThan(PROXY_MAX_REQUEST_BYTES)
  })

  it('is the smallest one for a sender whose parts do not get through, for as long as the file fits in them', () => {
    const fits = MIN_PART_BYTES * MAX_UPLOAD_PARTS
    for (const size of [1, GiB, fits])
      expect(partSizeFor(size, MIN_PART_BYTES)).toBe(MIN_PART_BYTES)
    expect(partSizeFor(fits + 1, MIN_PART_BYTES)).toBeNull()
  })

  it('does not exist for a file that no number of parts holds', () => {
    expect(partSizeFor(most + 1)).toBeNull()
    expect(partSizeFor(most + 1, GiB)).toBeLessThanOrEqual(GiB)
  })
})
