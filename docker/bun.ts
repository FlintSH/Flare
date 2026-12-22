/**
 * The image's `bun`, `bunx` and `node`. bun.sh compiles this file into Bun's
 * runtime and leaves out the package manager, bundler, test runner and type
 * checker, which are nearly half of Bun and which Flare never runs.
 *
 * A compiled program always starts its own entry file. So this file starts the
 * one on the command line, and evens out what `bun FILE` does differently.
 * Everything else is refused, so that no command looks as if it had worked.
 */
import { existsSync, readFileSync } from 'node:fs'
import { basename, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

function refuse(problem: string): never {
  console.error(
    `error: ${problem}. This image only has Bun's runtime: "bun FILE", "bun -e CODE" and "bun x prisma" work, Bun's other commands and options don't. More about this: https://flintsh.github.io/Flare/hosting/docker.html`
  )
  process.exit(1)
}

/** A file of Flare's, from its folder or, started elsewhere, from the image's. */
const ofFlare = (file: string) => (existsSync(file) ? file : `/app/${file}`)

const name = basename(process.argv0)
const args = process.argv.slice(2)

// `run` and `--bun` make no difference here: Flare's folder has one package
// script that can run, and there is no other runtime to choose from.
let runsPackage = name === 'bunx'
while (['run', '--bun', 'x'].includes(args[0])) {
  if (args.shift() === 'x') runsPackage = true
}

let script = args.shift()
if (runsPackage) {
  if (script !== 'prisma') refuse(`Package not found "${script ?? ''}"`)
  script = ofFlare('node_modules/prisma/build/index.js')
} else if (name !== 'node' && script === 'start') {
  script = ofFlare('dist/server/index.mjs')
} else if (name !== 'node' && (script === '--version' || script === '-v')) {
  console.log(Bun.version)
  process.exit()
}
if (!script) refuse('Missing script to execute')

// Bun refuses most options that need a part this file lacks. A compiled
// program ignores these two without a word.
const ignored = process.execArgv.find((option) =>
  /^--(inspect|dns-result-order)/.test(option)
)
if (ignored) refuse(`"${ignored}" has no effect`)

let file: string | undefined
let url: string
if (script === '-e' || script === '--eval') {
  const code = Buffer.from(args.shift() ?? '').toString('base64')
  url = `data:text/typescript;base64,${code}`
} else {
  try {
    file = Bun.resolveSync(resolve(script), '/')
  } catch {
    refuse(`Module not found "${script}"`)
  }
  url = pathToFileURL(file).href
}

// Bun reads no .env files under the name `node` or with --no-env-file, but a
// compiled program has read them by now. Keep what the process started with.
if (name === 'node' || process.execArgv.includes('--no-env-file')) {
  const environment = readFileSync('/proc/self/environ', 'utf8').split('\0')
  const inherited = new Set(environment.map((entry) => entry.split('=')[0]))
  for (const variable in process.env) {
    if (!inherited.has(variable)) delete process.env[variable]
  }
}

// Bun applies a TZ from a .env file at its start. A compiled program only does
// so when the variable is set again.
const { TZ } = process.env
if (TZ) process.env.TZ = TZ

// Scripts look here to find out whether they are the one that was started. The
// Prisma CLI, for one, does nothing at all when `require.main` isn't itself.
const started = file && (name === 'node' ? [resolve(script)] : [file])
process.argv.splice(0, Infinity, process.execPath, ...(started || []), ...args)
Object.assign(Bun, { main: file ?? resolve('[eval]') })

const { default: server } = await import(url)

/**
 * Bun serves the default export of the entry file if it has a fetch handler,
 * and this file is the entry.
 * @public
 */
export default server
