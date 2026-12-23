import { type ChildProcess, spawn } from 'node:child_process'
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const script = path.resolve(__dirname, '../../scripts/start.sh')

let dir: string
let child: ChildProcess | undefined
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'flare-start-'))
})
afterEach(async () => {
  child?.kill('SIGKILL')
  child = undefined
  await rm(dir, { recursive: true, force: true })
})

/**
 * Runs the image's start script with a stand-in for `bun` that notes what it
 * was asked to run. `prepare` is what it does as the start-up program.
 */
async function start(prepare: string) {
  const calls = path.join(dir, 'calls')
  await writeFile(
    path.join(dir, 'bun'),
    `#!/bin/sh
echo "$1" >> '${calls}'
case $1 in */prepare.mjs) ${prepare} ;; esac
exit 7
`
  )
  await chmod(path.join(dir, 'bun'), 0o755)
  child = spawn('sh', [script], {
    env: { ...process.env, PATH: `${dir}:${process.env.PATH}` },
    stdio: 'ignore',
  })
  const ended = new Promise<number | null>((resolve) =>
    child!.once('exit', (code) => resolve(code))
  )
  const called = async () =>
    (await readFile(calls, 'utf8').catch(() => '')).trim().split('\n')
  return { ended, called }
}

const PREPARE = '/app/dist/server/prepare.mjs'
const SERVER = '/app/dist/server/index.mjs'

it('prepares the database, then turns into the server', async () => {
  const { ended, called } = await start('exit 0')
  expect(await ended).toBe(7)
  expect(await called()).toEqual([PREPARE, SERVER])
})

it('starts no server when that fails', async () => {
  const { ended, called } = await start('exit 1')
  expect(await ended).toBe(1)
  expect(await called()).toEqual([PREPARE])
})

it.each([
  ['SIGTERM', 143],
  ['SIGINT', 130],
] as const)(
  'on %s it lets the step in progress stop, and exits with %i',
  async (signal, status) => {
    const calls = `"${dir}/calls"`
    const { ended, called } = await start(
      `trap 'kill $!; echo stopped >> ${calls}; exit 143' TERM
      sleep 30 & echo waiting >> ${calls}; wait`
    )
    await vi.waitFor(async () =>
      expect(await called()).toEqual([PREPARE, 'waiting'])
    )
    child!.kill(signal)
    expect(await ended).toBe(status)
    expect(await called()).toEqual([PREPARE, 'waiting', 'stopped'])
  }
)
