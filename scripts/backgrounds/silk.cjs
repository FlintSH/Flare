// Draws public/backgrounds/silk.svg, the line field behind Flare's glass:
// one ribbon of fine lines rising from the lower left and turning once.
// The strokes are white because the page uses the file only as a mask; the
// colours come from the theme (see .page-light in app/globals.css).
//
//   node scripts/backgrounds/silk.cjs public/backgrounds/silk.svg
const fs = require('node:fs')

const out = process.argv[2] || 'silk.svg'
const W = 1600
const H = 1000
const LINES = 64
const STEPS = 60

const paths = []
for (let i = 0; i < LINES; i++) {
  const s = i / (LINES - 1)
  let d = ''
  for (let k = 0; k <= STEPS; k++) {
    const t = k / STEPS
    const x = -0.05 + t * 1.1
    // The ribbon's centre rises from 82% to 22% of the height, with a slow wave.
    const spine =
      0.82 -
      0.6 * (0.5 - 0.5 * Math.cos(Math.PI * t)) +
      0.06 * Math.sin(2 * Math.PI * (t * 1.1 + 0.4))
    // Narrow where it enters at the left, full width from the middle on.
    const width = 0.2 * (0.35 + 0.65 * Math.sin(Math.PI * Math.min(1, t * 1.1)))
    // Each line sits at its own angle around the ribbon, which turns once.
    const y = spine + width * Math.cos(Math.PI * s + 2 * Math.PI * 1.15 * t)
    d += `${k ? 'L' : 'M'}${(x * W).toFixed(0)} ${(y * H).toFixed(0)}`
  }
  // The middle lines are brightest, so the ribbon's edges fade out.
  const opacity = 0.25 + 0.75 * Math.sin(Math.PI * s)
  paths.push(`<path d="${d}" stroke-opacity="${opacity.toFixed(2)}"/>`)
}

fs.writeFileSync(
  out,
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid slice"><g fill="none" stroke="#fff" stroke-width="1.1">${paths.join('')}</g></svg>`
)
console.log(out, fs.statSync(out).size)
