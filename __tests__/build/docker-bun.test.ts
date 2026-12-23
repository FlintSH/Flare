import { spawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const build = path.resolve(__dirname, '../../docker/bun.sh')

const programs = {
  '.env': 'FROM_FILE=yes\nTZ=Asia/Tokyo\n',
  'node_modules/dep/package.json': '{ "exports": { ".": "./lib/dep.js" } }',
  'node_modules/dep/lib/dep.js': "module.exports = 'found'",
  // The Prisma CLI does nothing either when it isn't the program itself.
  'node_modules/prisma/build/index.js': `
    if (require.main === module) console.log('prisma', process.argv.slice(2))`,
  'dist/server/index.mjs': "console.log('Flare', process.argv.slice(2))",

  'main.mjs': `
    import dep from 'dep'
    console.log(import.meta.main, dep, process.env.FROM_FILE)
    console.log(process.argv.slice(1), process.execArgv)
    console.log(new Date(0).toLocaleString('de'))`,
  'main.cjs': `
    if (require.main === module) console.log(process.argv.slice(1))
    process.on('exit', (code) => console.log('exits with', code))
    process.exitCode = 3`,
  'stdin.mjs': 'console.log((await Bun.stdin.text()).toUpperCase())',
  'throws.ts': `
    interface Problem { reason: string }
    function fail({ reason }: Problem): never {
      throw new Error(reason)
    }
    fail({ reason: 'on line 4' })`,
  'rejects.mjs': "Promise.reject(new Error('nobody catches this'))",

  'fork.mjs': `
    import { fork } from 'node:child_process'
    const child = fork(import.meta.dirname + '/child.mjs', ['argument'], {
      execArgv: [],
      serialization: 'advanced',
    })
    child.on('message', (message) => console.log(message))
    child.on('exit', (code) => console.log('exit code', code))
    child.send(new Map([['bytes', new Uint8Array([1, 2, 3])]]))`,
  'child.mjs': `
    process.on('message', (message) => {
      process.send({ argv: process.argv.slice(2), bytes: message.get('bytes') })
      process.disconnect()
    })`,
  'worker.mjs': `
    import { isMainThread, parentPort, Worker } from 'node:worker_threads'
    if (isMainThread) {
      new Worker(import.meta.filename).on('message', console.log)
    } else {
      parentPort.postMessage('from the worker')
    }`,
}

const places = {
  bun: 'usr/local/bin/bun',
  bunx: 'usr/local/bin/bunx',
  node: 'usr/local/bun-node-fallback-bin/node',
}

let folder = ''

function run(
  which: 'image' | 'whole',
  name: keyof typeof places,
  args: string[],
  env = {}
) {
  const { status, stdout, stderr } = spawnSync(
    path.join(folder, which, places[name]),
    args,
    {
      cwd: path.join(folder, 'app'),
      env: { HOME: folder, NO_COLOR: '1', ...env },
      input: 'typed',
      encoding: 'utf8',
    }
  )
  return { status, stdout, stderr }
}

/** Runs a program with the image's Bun and with the whole one. */
function same(name: keyof typeof places, ...args: string[]) {
  const result = run('image', name, args)
  expect(result).toEqual(run('whole', name, args))
  return result
}

// The image is always Linux, and its Bun reads /proc.
describe.skipIf(process.platform !== 'linux')(
  "the image's Bun",
  { timeout: 30_000 },
  () => {
    beforeAll(() => {
      folder = mkdtempSync(path.join(tmpdir(), 'flare-docker-bun-'))
      const built = spawnSync('sh', [build, path.join(folder, 'image')], {
        encoding: 'utf8',
      })
      expect(built.status, built.stderr).toBe(0)

      const whole = spawnSync('bun', ['-p', 'process.execPath'], {
        encoding: 'utf8',
      }).stdout.trim()
      for (const place of Object.values(places)) {
        const link = path.join(folder, 'whole', place)
        mkdirSync(path.dirname(link), { recursive: true })
        symlinkSync(whole, link)
      }
      for (const [name, code] of Object.entries(programs)) {
        const file = path.join(folder, 'app', name)
        mkdirSync(path.dirname(file), { recursive: true })
        writeFileSync(file, code)
      }
    }, 60_000)

    afterAll(() => {
      if (folder) rmSync(folder, { recursive: true, force: true })
    })

    it('starts a program with its arguments, packages and .env file', () => {
      const { stdout } = same('bun', 'main.mjs', '--flag', 'a b')
      expect(stdout).toContain('true found yes')
      expect(stdout).toContain('1.1.1970, 09:00:00')
      same('bun', 'run', './main.mjs')
      expect(same('bun', 'stdin.mjs').stdout).toBe('TYPED\n')
    })

    it('starts a program as Node.js without the .env file', () => {
      const { stdout } = same('node', 'main.mjs', 'argument')
      expect(stdout).toContain('true found undefined')
    })

    it('starts programs that check whether they are the main one', () => {
      const { status, stdout } = same('bun', 'main.cjs', 'argument')
      expect(stdout).toMatch(/main\.cjs[^]*argument[^]*exits with 3/)
      expect(status).toBe(3)
    })

    it('reports errors where they are in the source', () => {
      const { status, stderr } = same('bun', 'throws.ts')
      expect(stderr).toMatch(/error: on line 4[^]*throws\.ts:4:/)
      expect(status).toBe(1)
      expect(same('bun', 'rejects.mjs').status).toBe(1)
    })

    it('starts other programs and workers', () => {
      const { stdout } = same('bun', 'fork.mjs')
      expect(stdout).toMatch(/argument[^]*1, 2, 3[^]*exit code 0/)
      expect(same('bun', 'worker.mjs').stdout).toBe('from the worker\n')
    })

    it('answers short questions', () => {
      expect(same('bun', '--version').stdout).toMatch(/^\d+\.\d+\.\d+\n$/)
      expect(same('bun', '-e', 'console.log(1 as number)').stdout).toBe('1\n')
    })

    it.each([
      ['bunx', ['prisma', 'migrate', 'status']],
      ['bun', ['x', 'prisma', 'migrate', 'status']],
      ['bun', ['--bun', 'x', 'prisma', 'migrate', 'status']],
    ] as const)('runs Prisma with %s %j', (name, args) => {
      expect(run('image', name, [...args])).toEqual({
        status: 0,
        stdout: 'prisma [ "migrate", "status" ]\n',
        stderr: '',
      })
    })

    it.each([[['start']], [['run', 'start']], [['--bun', 'run', 'start']]])(
      'starts Flare with bun %j',
      (args) => {
        expect(run('image', 'bun', args)).toEqual({
          status: 0,
          stdout: 'Flare []\n',
          stderr: '',
        })
      }
    )

    it.each([
      [],
      ['install'],
      ['add', 'dep'],
      ['x', 'cowsay'],
      ['test'],
      ['build', 'main.mjs'],
      ['run', 'build'],
      ['missing.mjs'],
    ])('refuses what needs the whole Bun: %s', (...args) => {
      const { status, stdout, stderr } = run('image', 'bun', args)
      expect(stderr).toMatch(/^error: .+ This image only has Bun's runtime/)
      expect(stdout).toBe('')
      expect(status).toBe(1)
    })

    it('refuses options that would do nothing', () => {
      const env = { BUN_OPTIONS: '--inspect' }
      const { status, stderr } = run('image', 'bun', ['main.mjs'], env)
      expect(stderr).toContain('"--inspect" has no effect')
      expect(status).toBe(1)
    })
  }
)
