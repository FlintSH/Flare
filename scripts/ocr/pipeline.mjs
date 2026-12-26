// The parts of reading text that don't need the models: turning the
// detector's map into text boxes, cutting each box out for recognition,
// decoding what the recognizer read, and putting the pieces back into lines. Plain functions over pixel buffers, so they can be tested
// without onnxruntime. They follow PaddleOCR's reference pre and post
// processing (DBPostProcess, get_rotate_crop_image, CTCLabelDecode).

/** Detection and recognition both take pixels in this order. */
const BGR = [2, 1, 0]

// Detection, from the detector's inference.yml.
export const DETECTION = {
  mean: [0.485, 0.456, 0.406],
  std: [0.229, 0.224, 0.225],
  /** A pixel belongs to text above this. */
  threshold: 0.2,
  /** A box is kept when its pixels average above this. */
  boxThreshold: 0.45,
  /** How far a box grows past the shrunk text the model marks. */
  unclipRatio: 1.4,
  /** Boxes narrower than this, in pixels of the map, are noise. */
  minSide: 3,
  maxCandidates: 3000,
}

// Recognition, from the recognizer's inference.yml.
export const RECOGNITION = {
  height: 48,
  /** Narrower lines are padded to this width, as in training. */
  minWidth: 320,
  /** Longer lines are squeezed to this width. */
  maxWidth: 3200,
}

/**
 * The longest side the detector looks at. Finding lines needs less detail
 * than reading them, and the detector's time and memory grow with the area:
 * a 4032 px photo peaks near 1 GB at this size.
 */
const DETECTION_SIDE = 1920

/**
 * The size the detector sees: the image's own size, cut down so its long
 * side is at most `DETECTION_SIDE` and up, as far as that allows, so its
 * short side is at least 64, then rounded to multiples of 32, at least 32,
 * which the network needs.
 */
export function detectionSize(width, height) {
  const long = Math.max(width, height)
  const short = Math.min(width, height)
  let scale = Math.min(1, DETECTION_SIDE / long)
  // Thin images are enlarged so the detector sees some height, but never
  // past the long-side cap: a 4096 by 1 strip would otherwise become
  // 262144 by 64.
  if (short * scale < 64) scale = Math.min(64 / short, DETECTION_SIDE / long)
  const round = (value) => Math.max(32, Math.round((value * scale) / 32) * 32)
  return { width: round(width), height: round(height) }
}

/**
 * Detection input from RGB pixels already resized to the detection size:
 * BGR planes, normalised.
 */
export function detectionInput(rgb, width, height) {
  const plane = width * height
  const data = new Float32Array(3 * plane)
  for (let channel = 0; channel < 3; channel++) {
    const source = BGR[channel]
    const mean = DETECTION.mean[channel]
    const std = DETECTION.std[channel]
    const offset = channel * plane
    for (let pixel = 0; pixel < plane; pixel++)
      data[offset + pixel] = (rgb[pixel * 3 + source] / 255 - mean) / std
  }
  return data
}

function cross(o, a, b) {
  return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])
}

/** Convex hull, counter-clockwise, by the monotone chain. */
export function convexHull(points) {
  const sorted = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1])
  if (sorted.length <= 2) return sorted
  const lower = []
  for (const point of sorted) {
    while (
      lower.length >= 2 &&
      cross(lower[lower.length - 2], lower[lower.length - 1], point) <= 0
    )
      lower.pop()
    lower.push(point)
  }
  const upper = []
  for (let index = sorted.length - 1; index >= 0; index--) {
    const point = sorted[index]
    while (
      upper.length >= 2 &&
      cross(upper[upper.length - 2], upper[upper.length - 1], point) <= 0
    )
      upper.pop()
    upper.push(point)
  }
  upper.pop()
  lower.pop()
  return lower.concat(upper)
}

/**
 * The smallest rectangle around the points, at any angle, by trying each
 * hull edge's direction. Returns its centre, side lengths and the unit
 * vectors along them.
 */
export function minAreaRect(points) {
  const hull = convexHull(points)
  if (hull.length === 1)
    return { cx: hull[0][0], cy: hull[0][1], w: 0, h: 0, u: [1, 0], v: [0, 1] }
  let best = null
  for (let index = 0; index < hull.length; index++) {
    const a = hull[index]
    const b = hull[(index + 1) % hull.length]
    const length = Math.hypot(b[0] - a[0], b[1] - a[1])
    if (!length) continue
    const u = [(b[0] - a[0]) / length, (b[1] - a[1]) / length]
    const v = [-u[1], u[0]]
    let minU = Infinity
    let maxU = -Infinity
    let minV = Infinity
    let maxV = -Infinity
    for (const point of hull) {
      const pu = point[0] * u[0] + point[1] * u[1]
      const pv = point[0] * v[0] + point[1] * v[1]
      if (pu < minU) minU = pu
      if (pu > maxU) maxU = pu
      if (pv < minV) minV = pv
      if (pv > maxV) maxV = pv
    }
    const area = (maxU - minU) * (maxV - minV)
    if (!best || area < best.area) {
      const mu = (minU + maxU) / 2
      const mv = (minV + maxV) / 2
      best = {
        area,
        cx: mu * u[0] + mv * v[0],
        cy: mu * u[1] + mv * v[1],
        w: maxU - minU,
        h: maxV - minV,
        u,
        v,
      }
    }
  }
  return best
}

/**
 * A rectangle's corners as top-left, top-right, bottom-right, bottom-left,
 * with its long side read as the top when it is wider than tall.
 */
export function corners({ cx, cy, w, h, u, v }) {
  const hw = w / 2
  const hh = h / 2
  const points = [
    [cx - u[0] * hw - v[0] * hh, cy - u[1] * hw - v[1] * hh],
    [cx + u[0] * hw - v[0] * hh, cy + u[1] * hw - v[1] * hh],
    [cx + u[0] * hw + v[0] * hh, cy + u[1] * hw + v[1] * hh],
    [cx - u[0] * hw + v[0] * hh, cy - u[1] * hw + v[1] * hh],
  ]
  // PaddleOCR's order: the two leftmost points by x make the left side, each
  // side's upper point first.
  const byX = [...points].sort((a, b) => a[0] - b[0])
  const [l1, l2] = byX[0][1] <= byX[1][1] ? [byX[0], byX[1]] : [byX[1], byX[0]]
  const [r1, r2] = byX[2][1] <= byX[3][1] ? [byX[2], byX[3]] : [byX[3], byX[2]]
  return [l1, r1, r2, l2]
}

/** The mean of the map inside a convex quadrilateral. */
function quadScore(map, width, height, quad) {
  const xs = quad.map((p) => p[0])
  const ys = quad.map((p) => p[1])
  const x0 = Math.max(0, Math.floor(Math.min(...xs)))
  const x1 = Math.min(width - 1, Math.ceil(Math.max(...xs)))
  const y0 = Math.max(0, Math.floor(Math.min(...ys)))
  const y1 = Math.min(height - 1, Math.ceil(Math.max(...ys)))
  let sum = 0
  let count = 0
  for (let y = y0; y <= y1; y++)
    for (let x = x0; x <= x1; x++) {
      let inside = true
      for (let index = 0; index < 4 && inside; index++) {
        const a = quad[index]
        const b = quad[(index + 1) % 4]
        if (cross(a, b, [x, y]) < 0) inside = false
      }
      if (!inside) continue
      sum += map[y * width + x]
      count++
    }
  return count ? sum / count : 0
}

/**
 * Text boxes from the detector's probability map, in the map's pixels:
 * each a quadrilateral (top-left, top-right, bottom-right, bottom-left) and
 * its score. Each connected region of likely text becomes the smallest
 * rectangle around it, grown back to the text's full size.
 */
export function boxesFromMap(map, width, height) {
  const labels = new Int32Array(width * height)
  const stack = new Int32Array(width * height)
  const boxes = []
  let regions = 0
  for (let start = 0; start < labels.length; start++) {
    if (labels[start] || map[start] <= DETECTION.threshold) continue
    if (++regions > DETECTION.maxCandidates) break
    // One region by flood fill; its edge pixels describe its shape.
    const edge = []
    let top = 0
    stack[top++] = start
    labels[start] = regions
    while (top) {
      const index = stack[--top]
      const x = index % width
      const y = (index - x) / width
      let boundary = false
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          if (!dx && !dy) continue
          const nx = x + dx
          const ny = y + dy
          if (nx < 0 || ny < 0 || nx >= width || ny >= height) {
            boundary = true
            continue
          }
          const next = ny * width + nx
          if (map[next] <= DETECTION.threshold) {
            boundary = true
            continue
          }
          if (!labels[next]) {
            labels[next] = regions
            stack[top++] = next
          }
        }
      if (boundary) edge.push([x, y])
    }
    if (edge.length < 4) continue
    const rect = minAreaRect(edge)
    if (Math.min(rect.w, rect.h) < DETECTION.minSide) continue
    const score = quadScore(map, width, height, corners(rect))
    if (score < DETECTION.boxThreshold) continue
    // Grown by area × ratio / perimeter on every side, as PaddleOCR's unclip.
    const grow =
      (rect.w * rect.h * DETECTION.unclipRatio) / (2 * (rect.w + rect.h))
    const grown = { ...rect, w: rect.w + 2 * grow, h: rect.h + 2 * grow }
    if (Math.min(grown.w, grown.h) < DETECTION.minSide + 2) continue
    boxes.push({ quad: corners(grown), score })
  }
  return boxes
}

/** Moves boxes from the map's pixels to the image's, kept inside it. */
export function scaleBoxes(boxes, from, to) {
  const sx = to.width / from.width
  const sy = to.height / from.height
  return boxes.map((box) => ({
    ...box,
    quad: box.quad.map(([x, y]) => [
      Math.min(Math.max(Math.round(x * sx), 0), to.width),
      Math.min(Math.max(Math.round(y * sy), 0), to.height),
    ]),
  }))
}

function distance(a, b) {
  return Math.hypot(a[0] - b[0], a[1] - b[1])
}

/**
 * How a box is read: its corners, turned a quarter counter-clockwise when
 * the box is tall, as it then holds text running down, and the width it
 * has once straightened to the recognizer's height.
 */
export function lineShape(quad) {
  let [tl, tr, br, bl] = quad
  let across = Math.max(distance(tl, tr), distance(bl, br))
  let down = Math.max(distance(tl, bl), distance(tr, br))
  if (down >= across * 1.5) {
    ;[tl, tr, br, bl] = [tr, br, bl, tl]
    ;[across, down] = [down, across]
  }
  const width = Math.max(
    1,
    Math.min(
      RECOGNITION.maxWidth,
      Math.ceil((RECOGNITION.height * across) / Math.max(down, 1))
    )
  )
  return { corners: [tl, tr, br, bl], width }
}

/**
 * A box cut from the image and straightened to the recognizer's height, as
 * BGR planes normalised to -1…1, with its width, as `lineShape` gives it.
 */
export function cropLine(rgb, width, height, quad) {
  const shape = lineShape(quad)
  const [tl, tr, br, bl] = shape.corners
  const target = RECOGNITION.height
  const lineWidth = shape.width
  const plane = target * lineWidth
  const data = new Float32Array(3 * plane)
  for (let row = 0; row < target; row++) {
    const v = (row + 0.5) / target
    // The two edges at this height, then across between them.
    const lx = tl[0] + (bl[0] - tl[0]) * v
    const ly = tl[1] + (bl[1] - tl[1]) * v
    const rx = tr[0] + (br[0] - tr[0]) * v
    const ry = tr[1] + (br[1] - tr[1]) * v
    for (let column = 0; column < lineWidth; column++) {
      const u = (column + 0.5) / lineWidth
      const sx = Math.min(Math.max(lx + (rx - lx) * u - 0.5, 0), width - 1)
      const sy = Math.min(Math.max(ly + (ry - ly) * u - 0.5, 0), height - 1)
      const x0 = Math.floor(sx)
      const y0 = Math.floor(sy)
      const x1 = Math.min(x0 + 1, width - 1)
      const y1 = Math.min(y0 + 1, height - 1)
      const fx = sx - x0
      const fy = sy - y0
      const at = row * lineWidth + column
      for (let channel = 0; channel < 3; channel++) {
        const source = BGR[channel]
        const value =
          rgb[(y0 * width + x0) * 3 + source] * (1 - fx) * (1 - fy) +
          rgb[(y0 * width + x1) * 3 + source] * fx * (1 - fy) +
          rgb[(y1 * width + x0) * 3 + source] * (1 - fx) * fy +
          rgb[(y1 * width + x1) * 3 + source] * fx * fy
        data[channel * plane + at] = value / 127.5 - 1
      }
    }
  }
  return { data, width: lineWidth }
}

/**
 * The widest batch, padding included: 8 of the narrowest lines, or one long
 * one. A wider batch takes more memory, and more time for each line.
 */
const BATCH_WIDTH = 2560

/**
 * Splits lines, narrowest first, into the batches the recognizer reads: at
 * most `most` lines each, and fewer when they are wide.
 */
export function recognitionGroups(lines, most) {
  const groups = []
  for (const line of lines) {
    const width = Math.max(RECOGNITION.minWidth, line.width)
    const group = groups.at(-1)
    if (group?.length < most && (group.length + 1) * width <= BATCH_WIDTH)
      group.push(line)
    else groups.push([line])
  }
  return groups
}

/**
 * Lines of similar width batched together for the recognizer, each padded
 * on the right to the batch's widest, at least the training width.
 */
export function recognitionBatch(lines) {
  const width = Math.max(
    RECOGNITION.minWidth,
    ...lines.map((line) => line.width)
  )
  const height = RECOGNITION.height
  const plane = height * width
  // Padding is 0 after normalising, as PaddleOCR pads.
  const data = new Float32Array(lines.length * 3 * plane)
  lines.forEach((line, index) => {
    for (let channel = 0; channel < 3; channel++)
      for (let row = 0; row < height; row++) {
        const from = channel * height * line.width + row * line.width
        data.set(
          line.data.subarray(from, from + line.width),
          index * 3 * plane + channel * plane + row * width
        )
      }
  })
  return { data, dims: [lines.length, 3, height, width] }
}

/**
 * The recognizer's alphabet from its inference.yml: index 0 is CTC's blank,
 * then the listed characters, then a space.
 */
export function parseCharacters(yml) {
  const lines = yml.split('\n')
  const start = lines.findIndex((line) => line.trim() === 'character_dict:')
  if (start < 0) throw new Error('The recognizer has no character list')
  const characters = ['']
  for (const line of lines.slice(start + 1)) {
    if (!line.startsWith('  - ')) break
    let value = line.slice(4)
    if (value.length > 1 && value.startsWith("'") && value.endsWith("'"))
      value = value.slice(1, -1).replaceAll("''", "'")
    else if (value.length > 1 && value.startsWith('"') && value.endsWith('"'))
      value = JSON.parse(value)
    characters.push(value)
  }
  characters.push(' ')
  return characters
}

/**
 * Greedy CTC decoding of one line: the likeliest character at each step,
 * repeats and blanks dropped. The score is the mean probability of the
 * characters kept.
 */
export function decodeLine(probabilities, steps, classes, characters, row = 0) {
  let text = ''
  let total = 0
  let kept = 0
  let previous = -1
  const base = row * steps * classes
  for (let step = 0; step < steps; step++) {
    const offset = base + step * classes
    let best = 0
    let bestValue = probabilities[offset]
    for (let index = 1; index < classes; index++) {
      const value = probabilities[offset + index]
      if (value > bestValue) {
        best = index
        bestValue = value
      }
    }
    if (best !== 0 && best !== previous) {
      text += characters[best] ?? ''
      total += bestValue
      kept++
    }
    previous = best
  }
  return { text: text.trim(), score: kept ? total / kept : 0 }
}

/**
 * Where a piece sits along its own slant: its centre, direction, thickness
 * across, and where its line meets the page's left edge. A box tilted more
 * than 45 degrees, as text running down, is placed as if level.
 */
function placePiece(piece) {
  const [tl, tr, br, bl] = piece.quad
  const x = piece.quad.reduce((sum, p) => sum + p[0], 0) / 4
  const y = piece.quad.reduce((sum, p) => sum + p[1], 0) / 4
  let angle = Math.atan2(tr[1] - tl[1], tr[0] - tl[0])
  let thickness = (distance(tl, bl) + distance(tr, br)) / 2
  if (Math.abs(angle) > Math.PI / 4) {
    const ys = piece.quad.map((p) => p[1])
    angle = 0
    thickness = Math.max(...ys) - Math.min(...ys)
  }
  return { ...piece, x, y, angle, thickness }
}

/**
 * Read pieces in reading order: grouped into lines by how much they
 * overlap across the line's slant, so the rows of a tilted page stay apart;
 * each line in order along it, joined by spaces, lines top to bottom by
 * newlines.
 */
export function arrangeLines(pieces) {
  const placed = pieces.filter((piece) => piece.text).map(placePiece)
  if (placed.length === 0) return ''
  const left = Math.min(...placed.map((piece) => piece.x))
  placed.sort((a, b) => a.y - b.y || a.x - b.x)
  const lines = []
  for (const piece of placed) {
    const line = lines.find(({ first }) => {
      // Where the piece's centre sits across the line's slant, then how much
      // the two overlap that way, as boxes of text of different sizes do on
      // one line.
      const offset =
        -Math.sin(first.angle) * (piece.x - first.x) +
        Math.cos(first.angle) * (piece.y - first.y)
      const overlap =
        Math.min(offset + piece.thickness / 2, first.thickness / 2) -
        Math.max(offset - piece.thickness / 2, -first.thickness / 2)
      return overlap > 0.5 * Math.min(piece.thickness, first.thickness)
    })
    if (line) line.pieces.push(piece)
    else
      lines.push({
        first: piece,
        // Where the line crosses the page's left edge, to order the lines.
        start: piece.y - Math.tan(piece.angle) * (piece.x - left),
        pieces: [piece],
      })
  }
  return lines
    .sort((a, b) => a.start - b.start)
    .map(({ first, pieces: row }) => {
      const along = (piece) =>
        Math.cos(first.angle) * piece.x + Math.sin(first.angle) * piece.y
      return row
        .sort((a, b) => along(a) - along(b))
        .map((piece) => piece.text)
        .join(' ')
    })
    .join('\n')
}
