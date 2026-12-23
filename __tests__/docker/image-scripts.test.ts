import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { isIP } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { listenHost, listenPort } from '@/lib/http/listen-address'

const docker = path.resolve(__dirname, '../../docker')
let bin = ''

/** Puts a shell script called `name` first in the PATH of the script tested. */
function program(name: string, body: string) {
  writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 })
}

function run(script: string, args: string[], env: Record<string, string>) {
  const result = spawnSync('sh', [path.join(docker, script), ...args], {
    env: { ...env, PATH: `${bin}:${process.env.PATH}` },
    encoding: 'utf8',
  })
  return { ...result, lines: result.stdout.split('\n').filter(Boolean) }
}

beforeAll(() => {
  bin = mkdtempSync(path.join(tmpdir(), 'flare-image-scripts-'))
})

afterAll(() => {
  if (bin) rmSync(bin, { recursive: true, force: true })
})

describe("the image's health check", () => {
  // Prints the address it is asked for and fails, so the next one is tried.
  beforeEach(() => program('wget', 'for url; do :; done; echo "$url"; exit 1'))

  it.each<Record<string, string>>([
    {},
    { HOSTNAME: '0.0.0.0', PORT: '3000' },
    { HOSTNAME: '::', PORT: '8080' },
    { HOSTNAME: '3f1c2d9e8b7a' },
    { HOSTNAME: 'flare-1.example.com' },
    { HOSTNAME: '172.18.0.5' },
    { HOSTNAME: 'fd00::5' },
    { HOSTNAME: '0.0.0.0', FLARE_LISTEN_HOST: '10.0.0.7' },
    { HOSTNAME: '10.0.0.8', FLARE_LISTEN_HOST: '0.0.0.0' },
    { FLARE_LISTEN_HOST: '[::1]' },
    { FLARE_LISTEN_HOST: '::' },
    { FLARE_LISTEN_HOST: 'localhost' },
    { FLARE_LISTEN_HOST: 'flare.internal' },
  ])('asks the address and port Flare listens on: %o', (env) => {
    const host = listenHost(env)
    const loopback = !host || ['0.0.0.0', '::', 'localhost'].includes(host)
    const hosts = loopback
      ? ['127.0.0.1', '[::1]']
      : [isIP(host) === 6 ? `[${host}]` : host]
    const check = run('bin/healthcheck', [], env)
    expect(check.lines).toEqual(
      hosts.map((name) => `http://${name}:${listenPort(env)}/api/health`)
    )
    expect(check.status).toBe(1)
  })

  it('stops at the first address that answers and asks no proxy', () => {
    program('wget', 'echo "$*"')
    const check = run('bin/healthcheck', [], {})
    expect(check.lines).toEqual([
      '-q -Y off -T 3 -O - http://127.0.0.1:3000/api/health',
    ])
    expect(check.status).toBe(0)
  })
})

describe("the image's entrypoint", () => {
  const log = () => readFileSync(path.join(bin, 'log'), 'utf8').split('\n')

  beforeEach(() => {
    writeFileSync(path.join(bin, 'log'), '')
    for (const name of ['mkdir', 'chown', 'chmod', 'setpriv']) {
      program(name, `echo "${name} $*" >> "${bin}/log"`)
    }
  })

  it('gives the folders to nextjs and runs the command as that user', () => {
    program('id', 'echo 0')
    // As Docker makes a folder it mounts, next to one that is ready.
    program(
      'stat',
      `case "$2 $3" in
        '%u:%g /app/uploads') echo 0:0 ;;
        '%a /app/uploads') echo 755 ;;
        %u:%g*) echo 1001:1001 ;;
        *) echo 2775 ;;
      esac`
    )
    run('entrypoint.sh', ['/app/start.sh', 'with spaces'], {})
    expect(log()).toEqual([
      'mkdir -p /app/uploads',
      'chown -R 1001:1001 /app/uploads',
      'chmod ug+rwx,o+rx-w /app/uploads',
      'mkdir -p /app/tmp',
      'setpriv --reuid=1001 --regid=1001 --groups=1001 -- /app/start.sh with spaces',
      '',
    ])
  })

  it('runs the command directly when the container has another user', () => {
    program('id', 'echo 1000')
    const started = run('entrypoint.sh', ['echo', 'started'], { HOME: '/tmp' })
    expect(started.lines).toEqual(['started'])
    expect(started.stderr).toContain("User 1000 can't write to /app/uploads")
    expect(log()).toEqual([''])
  })
})
