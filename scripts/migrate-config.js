/**
 * Stores the settings a new instance starts with, unless some are saved. The
 * server does this itself when it first needs them; the script is for the
 * seeds that edit them before, and for start commands that still run it.
 */
const { spawnSync } = require('node:child_process')
const { existsSync } = require('node:fs')
const path = require('node:path')

const STEP = 'config'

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
