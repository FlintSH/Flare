import { type ChildProcess, spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'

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

// The image is always Linux.
it.skipIf(process.platform !== 'linux')(
  'finds prepare.mjs when it is compiled into the Bun of the image',
  () => {
    const folder = mkdtempSync(path.join(tmpdir(), 'flare-start-'))
    onTestFinished(() => rmSync(folder, { recursive: true }))
    const bun = path.join(folder, 'bun')
    const built = spawnSync(
      'bun',
      [
        'build',
        '--compile',
        '--format=esm',
        '--splitting',
        `--outfile=${bun}`,
        // The compiled code has no folder, so the build names the one it is for.
        `--define=import.meta.dirname=${JSON.stringify(folder)}`,
        ...['sharp', 'onnxruntime-node', 'vite'].map((n) => `--external=${n}`),
        'docker/bun.ts',
        'server/start.ts',
      ],
      { cwd: repo, encoding: 'utf8' }
    )
    expect(built.status, built.stderr).toBe(0)
    const start = path.join(folder, 'start.mjs')
    writeFileSync(start, "import '/$bunfs/root/server/start.js'")
    writeFileSync(
      path.join(folder, 'prepare.mjs'),
      "console.log('prepares'); process.exit(7)"
    )
    const { status, stdout, stderr } = spawnSync(bun, [start], {
      cwd: folder,
      env: { DATABASE_URL: 'postgresql://flare@127.0.0.1:1/flare' },
      encoding: 'utf8',
    })
    expect({ status, stdout, stderr }).toEqual({
      status: 7,
      stdout: 'prepares\n',
      stderr: '',
    })
  },
  60_000
)
