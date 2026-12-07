/**
 * `flare-plugin test plugin.ts`: reads a plugin and runs its tests the way
 * Flare's Run tests does, with the same code. The plugin runs in the same
 * QuickJS host, in a process that can read only the host and QuickJS, and
 * its calls are answered by the same simulation: nothing is sent, kept or
 * changed. `build.mjs` bundles this file with Flare's own plugin modules.
 */
import pkg from '@/package.json'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

import { testOutcome } from '@/components/plugins/test-words'

import { locateSandbox, stopHosts } from '@/lib/plugins/host'
import { type PluginProblem, readPlugin } from '@/lib/plugins/manifest'
import { describeCase } from '@/lib/plugins/results'
import { type TestReport, runPluginTests } from '@/lib/plugins/tests'

const USAGE = `Usage: flare-plugin test <plugin.ts> [--json]

Runs a Flare plugin's tests on your machine, the way Flare's Run tests does:
in the same sandbox, with nothing sent or changed.

Options:
  --json     Print the results as JSON
  --version  Print the Flare version these tests and types match
  --help     Show this`

const color = process.stdout.isTTY && !process.env.NO_COLOR
const paint = (code: number, text: string) =>
  color ? `\x1b[${code}m${text}\x1b[0m` : text
const green = (text: string) => paint(32, text)
const red = (text: string) => paint(31, text)
const dim = (text: string) => paint(2, text)

/** `plugin.ts:12:5: message`, as editors and terminals link it. */
function problemLine(file: string, problem: PluginProblem) {
  const at = problem.line
    ? `:${problem.line}${problem.column ? `:${problem.column}` : ''}`
    : ''
  return `${file}${at}: ${problem.message}`
}

function printReport(
  report: TestReport,
  cases: ReturnType<typeof describeCase>[]
) {
  const lines: string[] = []
  for (const [index, test] of cases.entries()) {
    const result = report.results[index]
    const mark = !result ? dim('-') : result.pass ? green('✓') : red('✗')
    lines.push(`  ${mark} ${test.name}`)
    if (result?.pass) continue
    lines.push(
      dim(
        `    ${test.input === test.name ? test.expected : `${test.input} → ${test.expected}`}`
      )
    )
    if (!result) continue
    lines.push(red(`    Got: ${result.got}`))
    for (const log of result.logs) lines.push(dim(`    log: ${log}`))
  }
  lines.push('', `Tests: ${testOutcome(report)}`)
  if (report.notRun)
    lines.push(`${report.notRun} not run: the tests reached their time limit.`)
  return lines.join('\n')
}

async function test(path: string, json: boolean): Promise<number> {
  const file = relative(process.cwd(), path) || path
  let source: string
  try {
    source = await readFile(path, 'utf8')
  } catch {
    console.error(`flare-plugin: can’t read ${file}`)
    return 2
  }
  const read = readPlugin(source)
  if (!read.ok) {
    if (json) console.log(JSON.stringify({ problems: read.problems }, null, 2))
    else
      console.error(
        read.problems.map((problem) => problemLine(file, problem)).join('\n')
      )
    return 1
  }
  const { manifest, code } = read
  const plugin = {
    id: manifest.id,
    name: manifest.name,
    version: manifest.version,
  }
  // As Run tests answers it, so a report can be matched to its source.
  const sourceHash = createHash('sha256').update(source).digest('hex')
  if (!manifest.tests.length) {
    if (json)
      console.log(
        JSON.stringify(
          {
            plugin,
            results: [],
            passed: 0,
            failed: 0,
            notRun: 0,
            sourceHash,
          },
          null,
          2
        )
      )
    else console.log(`${manifest.name} ${manifest.version}\n\nNo tests to run.`)
    return 0
  }
  const here = dirname(fileURLToPath(import.meta.url))
  locateSandbox(here, join(here, 'host.mjs'))
  let report: TestReport
  try {
    report = await runPluginTests({
      code,
      manifest,
      settings: {},
      userId: 'flare-plugin',
    })
  } finally {
    stopHosts()
  }
  if (json)
    console.log(JSON.stringify({ plugin, ...report, sourceHash }, null, 2))
  else
    console.log(
      `${manifest.name} ${manifest.version}\n\n${printReport(
        report,
        manifest.tests.map((item) =>
          describeCase(item, manifest.settings, manifest.actions)
        )
      )}`
    )
  return report.failed || report.notRun ? 1 : 0
}

async function main(argv: string[]): Promise<number> {
  let parsed
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        json: { type: 'boolean' },
        version: { type: 'boolean' },
        help: { type: 'boolean', short: 'h' },
      },
    })
  } catch (error) {
    console.error(`flare-plugin: ${(error as Error).message}\n\n${USAGE}`)
    return 2
  }
  const { values, positionals } = parsed
  if (values.version) {
    console.log(pkg.version)
    return 0
  }
  const [command, path, ...rest] = positionals
  if (values.help || !command) {
    console.log(USAGE)
    return values.help ? 0 : 2
  }
  if (command !== 'test' || !path || rest.length) {
    console.error(
      `flare-plugin: ${command === 'test' ? 'name one plugin file' : `${command} isn’t a command`}\n\n${USAGE}`
    )
    return 2
  }
  return test(path, Boolean(values.json))
}

process.exitCode = await main(process.argv.slice(2))
