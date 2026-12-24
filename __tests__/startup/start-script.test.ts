import { type ChildProcess, spawn } from 'node:child_process'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'

const repo = path.resolve(__dirname, '../..')

let child: ChildProcess | undefined
afterEach(() => {
  child?.kill('SIGKILL')
  child = undefined
})

/** Runs what the image runs. Port 1 of this machine has no database. */
function start(url = 'postgresql://flare@127.0.0.1:1/flare') {
  child = spawn('bun', ['server/start.ts'], {
    cwd: repo,
    env: { ...process.env, NODE_ENV: 'production', DATABASE_URL: url },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const output = { text: '' }
  child.stdout!.on('data', (chunk: Buffer) => (output.text += chunk))
  child.stderr!.on('data', (chunk: Buffer) => (output.text += chunk))
  const ended = new Promise<number | null>((resolve) =>
    child!.once('close', (code) => resolve(code))
  )
  return { ended, output }
}

it('starts no server when the database cannot be prepared', async () => {
  const { ended, output } = start('mysql://localhost/flare')
  expect(await ended).toBe(1)
  expect(output.text).toMatch(/P1012[^]*Failed to initialize database\s*$/)
})

it.each([
  ['SIGTERM', 143],
  ['SIGINT', 130],
] as const)(
  'on %s it lets the step in progress stop, and exits with %i',
  async (signal, status) => {
    const { ended, output } = start()
    await vi.waitFor(
      () => expect(output.text).toContain('Database not ready yet'),
      { timeout: 30_000 }
    )
    child!.kill(signal)
    expect(await ended).toBe(status)
    expect(output.text).toMatch(/Stopping before Flare starts\s*$/)
  }
)
