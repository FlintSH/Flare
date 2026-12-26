import { describe, expect, it } from 'vitest'

import {
  RECOGNITION,
  arrangeLines,
  boxesFromMap,
  cropLine,
  decodeLine,
  minAreaRect,
  parseCharacters,
  recognitionBatch,
  recognitionGroups,
  scaleBoxes,
} from '../../scripts/ocr/pipeline.mjs'

type Quad = [number, number][]

/** A detector map with text marked inside each rectangle. */
function map(width: number, height: number, rects: number[][]) {
  const values = new Float32Array(width * height)
  for (const [x0, y0, x1, y1] of rects)
    for (let y = y0; y < y1; y++)
      for (let x = x0; x < x1; x++) values[y * width + x] = 0.9
  return values
}

describe('OCR pipeline', () => {
  it('finds one box per line of text, grown past the shrunk mark', () => {
    const boxes = boxesFromMap(
      map(100, 60, [
        [10, 10, 70, 18],
        [10, 30, 40, 38],
      ]),
      100,
      60
    )
    expect(boxes).toHaveLength(2)
    const [first] = boxes.sort((a, b) => a.quad[0][1] - b.quad[0][1])
    expect(first.score).toBeCloseTo(0.9, 1)
    const [tl, tr, br, bl] = first.quad as Quad
    // Corners in reading order, and larger than the marked 60 × 8.
    expect(tl[0]).toBeLessThan(10)
    expect(tl[1]).toBeLessThan(10)
    expect(tr[0]).toBeGreaterThan(69)
    expect(br[1]).toBeGreaterThan(17)
    expect(bl[0]).toBeCloseTo(tl[0], 0)
  })

  it('leaves out specks and faint marks', () => {
    const values = map(50, 50, [[5, 5, 7, 7]])
    // A wide but faint region: above the pixel threshold, below the box one.
    for (let x = 10; x < 40; x++)
      for (let y = 20; y < 30; y++) values[y * 50 + x] = 0.3
    expect(boxesFromMap(values, 50, 50)).toEqual([])
  })

  it('fits a tilted line with a tilted box', () => {
    // Points along a line rising 1 in 4.
    const points: [number, number][] = []
    for (let x = 0; x <= 40; x++)
      for (let t = 0; t <= 4; t++) points.push([x, 20 - x / 4 + t])
    const rect = minAreaRect(points)!
    expect(Math.max(rect.w, rect.h)).toBeGreaterThan(40)
    expect(Math.min(rect.w, rect.h)).toBeLessThan(5)
    const angle = Math.abs(Math.atan2(rect.u[1], rect.u[0]))
    // About 14 degrees from level, either way along the line.
    expect(Math.min(angle, Math.PI - angle)).toBeCloseTo(Math.atan(0.25), 1)
  })

  it('moves boxes from the map to the image, kept inside it', () => {
    const [box] = scaleBoxes(
      [
        {
          quad: [
            [-2, 0],
            [32, 0],
            [32, 16],
            [-2, 16],
          ],
          score: 1,
        },
      ],
      { width: 32, height: 32 },
      { width: 64, height: 128 }
    )
    expect(box.quad).toEqual([
      [0, 0],
      [64, 0],
      [64, 64],
      [0, 64],
    ])
  })

  it('cuts a line out at the recognizer’s height, and turns text running down', () => {
    // A 4 × 2 image, red on the left, blue on the right.
    const rgb = new Uint8Array([
      255, 0, 0, 255, 0, 0, 0, 0, 255, 0, 0, 255, 255, 0, 0, 255, 0, 0, 0, 0,
      255, 0, 0, 255,
    ])
    const line = cropLine(rgb, 4, 2, [
      [0, 0],
      [4, 0],
      [4, 2],
      [0, 2],
    ])
    expect(line.width).toBe(RECOGNITION.height * 2)
    const plane = RECOGNITION.height * line.width
    // BGR planes from -1 to 1: blue plane low on the left, high on the right.
    expect(line.data[0]).toBeCloseTo(-1)
    expect(line.data[line.width - 1]).toBeCloseTo(1)
    expect(line.data[2 * plane]).toBeCloseTo(1)

    // A tall box is read as a turned line.
    const tall = cropLine(rgb, 4, 2, [
      [0, 0],
      [1, 0],
      [1, 2],
      [0, 2],
    ])
    expect(tall.width).toBe(RECOGNITION.height * 2)
  })

  it('reads fewer lines at once the wider they are', () => {
    const lines = [40, 300, 320, 700, 800, 860, 1290, 3200].map((width) => ({
      width,
    }))
    const widths = (most: number) =>
      recognitionGroups(lines, most).map((group) =>
        group.map((line) => line.width)
      )
    expect(widths(8)).toEqual([
      [40, 300, 320],
      [700, 800],
      [860],
      [1290],
      [3200],
    ])
    expect(widths(2)[0]).toEqual([40, 300])
    expect(recognitionGroups([], 8)).toEqual([])
  })

  it('pads a batch to its widest line, at least the training width', () => {
    const narrow = { data: new Float32Array(3 * 48 * 10).fill(0.5), width: 10 }
    const batch = recognitionBatch([narrow])
    expect(batch.dims).toEqual([1, 3, 48, RECOGNITION.minWidth])
    expect(batch.data[9]).toBe(0.5)
    expect(batch.data[10]).toBe(0)
  })

  it('reads the character list, quoted entries included', () => {
    const characters = parseCharacters(
      [
        'PostProcess:',
        '  name: CTCLabelDecode',
        '  character_dict:',
        "  - ''''",
        "  - '#'",
        '  - a',
        '  - 東',
        'Other: true',
      ].join('\n')
    )
    expect(characters).toEqual(['', "'", '#', 'a', '東', ' '])
  })

  it('decodes CTC output, dropping blanks and repeats', () => {
    const characters = ['', 'a', 'b', ' ']
    // Steps: a, a, blank, a, b, b, space, blank
    const best = [1, 1, 0, 1, 2, 2, 3, 0]
    const probabilities = new Float32Array(best.length * characters.length)
    best.forEach((index, step) => {
      probabilities.fill(0.01, step * 4, step * 4 + 4)
      probabilities[step * 4 + index] = 0.9
    })
    const decoded = decodeLine(probabilities, best.length, 4, characters)
    expect(decoded.text).toBe('aab')
    expect(decoded.score).toBeCloseTo(0.9)
  })

  it('puts pieces back in reading order', () => {
    const quad = (x: number, y: number, w: number, h: number) => [
      [x, y],
      [x + w, y],
      [x + w, y + h],
      [x, y + h],
    ]
    expect(
      arrangeLines([
        { text: 'world', quad: quad(60, 12, 40, 10) },
        { text: 'second line', quad: quad(10, 40, 80, 10) },
        { text: 'hello', quad: quad(10, 10, 40, 10) },
        { text: '', quad: quad(10, 70, 40, 10) },
      ])
    ).toBe('hello world\nsecond line')
    // Text of two sizes on one line, as on a receipt.
    expect(
      arrangeLines([
        { text: '$20', quad: quad(100, 10, 80, 40) },
        { text: 'Total', quad: quad(10, 30, 70, 20) },
      ])
    ).toBe('Total $20')
  })

  it('keeps the rows of a tilted page apart and in order', () => {
    // A box w wide and h thick, its top-left corner at (x, y), turned by
    // `degrees` clockwise.
    const tilted = (
      x: number,
      y: number,
      w: number,
      h: number,
      degrees = 8
    ) => {
      const t = (degrees * Math.PI) / 180
      const along = [Math.cos(t), Math.sin(t)]
      const down = [-Math.sin(t), Math.cos(t)]
      const at = (a: number, d: number) => [
        x + along[0] * a + down[0] * d,
        y + along[1] * a + down[1] * d,
      ]
      return [at(0, 0), at(w, 0), at(w, h), at(0, h)]
    }
    // Rows 50 pixels apart, which overlap on the page when tilted.
    expect(
      arrangeLines([
        { text: 'Second line', quad: tilted(10, 60, 700, 30) },
        { text: 'First line', quad: tilted(10, 10, 700, 30) },
      ])
    ).toBe('First line\nSecond line')
    // A tilted row read in two pieces stays one line, in order.
    const t = (8 * Math.PI) / 180
    expect(
      arrangeLines([
        {
          text: 'right',
          quad: tilted(10 + 400 * Math.cos(t), 10 + 400 * Math.sin(t), 300, 30),
        },
        { text: 'left', quad: tilted(10, 10, 380, 30) },
        { text: 'below', quad: tilted(10, 60, 700, 30) },
      ])
    ).toBe('left right\nbelow')
  })
})
