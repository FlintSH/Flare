/**
 * Hashes file passwords still stored as plain text, as the first releases of
 * Flare did. In the image, start.sh has this done already; the script is for
 * source installs and for start commands of your own.
 */
const { spawnSync } = require('node:child_process')
const { existsSync } = require('node:fs')
const path = require('node:path')

const STEP = 'passwords'

// A checkout runs the source: its bundle may be from before the last update,
// or not built yet. The image has only the bundle.
const source = path.join(__dirname, '../server/prepare.ts')
const entry = existsSync(source)
  ? source
  : path.join(__dirname, '../dist/server/prepare.mjs')

if (typeof Bun === 'undefined') {
  // Flare's instructions called this with Node up to version 3.2.0.
  const { error, status } = spawnSync('bun', [entry, STEP], {
    stdio: 'inherit',
  })
  if (error) console.error(`This script needs Bun: ${error.message}`)
  process.exitCode = status ?? 1
} else {
  process.argv.splice(2, Infinity, STEP)
  import(entry)
}
