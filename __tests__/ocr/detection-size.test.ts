import { describe, expect, it } from 'vitest'

import { detectionSize } from '../../scripts/ocr/pipeline.mjs'

describe('the size the text detector looks at', () => {
  it('keeps a screenshot at its own size, in multiples of 32', () => {
    expect(detectionSize(1440, 900)).toEqual({ width: 1440, height: 896 })
  })

  it('shrinks a large photo to 1920 on its long side', () => {
    expect(detectionSize(4032, 3024)).toEqual({ width: 1920, height: 1440 })
  })

  it('enlarges a thin strip without passing the cap', () => {
    expect(detectionSize(300, 20)).toEqual({ width: 960, height: 64 })
    // Enlarging 4096 by 1 to a short side of 64 would make it 262144 wide.
    const strip = detectionSize(4096, 1)
    expect(strip.width).toBeLessThanOrEqual(1920)
    expect(strip.width * strip.height).toBeLessThanOrEqual(1920 * 1920)
  })
})
