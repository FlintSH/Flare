import pkg from '@/package.json'
import { buildPackage, bundle } from '@/packages/flare-plugin/build.mjs'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { EXAMPLES, readExample } from '@/lib/plugins/examples'
import { stopHosts } from '@/lib/plugins/host'
import { readPlugin } from '@/lib/plugins/manifest'
import { runPluginTests } from '@/lib/plugins/tests'

// Building bundles Flare's plugin modules; the first run compiles QuickJS.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 })

const DIST = path.join(process.cwd(), 'packages', 'flare-plugin', 'dist')

let scratch: string

beforeAll(async () => {
  await buildPackage()
  scratch = await mkdtemp(path.join(tmpdir(), 'flare-plugin-'))
})

afterAll(async () => {
  stopHosts()
  if (scratch) await rm(scratch, { recursive: true, force: true })
})

/** Runs the built command, in `scratch`. */
async function cli(...args: string[]) {
  try {
    const { stdout, stderr } = await promisify(execFile)(
      process.execPath,
      [path.join(DIST, 'cli.mjs'), ...args],
      { cwd: scratch, env: { ...process.env, NO_COLOR: '1' } }
    )
    return { code: 0, stdout, stderr }
  } catch (error) {
    const failed = error as { code: number; stdout: string; stderr: string }
    return { code: failed.code, stdout: failed.stdout, stderr: failed.stderr }
  }
}

async function plugin(name: string, source: string) {
  await writeFile(path.join(scratch, name), source)
  return name
}

const TAG_DOCUMENTS = `import { definePlugin } from 'flare-plugin'

export default definePlugin({
  id: 'tag-documents',
  name: 'Tag documents',
  version: '1.0.0',
  permissions: ['files:organize'],
  onUpload(upload, { log }) {
    log('saw', upload.name)
    if (upload.type === 'application/pdf') return { tags: ['doc'] }
  },
  tests: [
    {
      name: 'Tags a PDF',
      upload: { name: 'a.pdf', type: 'application/pdf' },
      expect: { changes: { tags: ['document'] } },
    },
    { upload: { name: 'b.png', type: 'image/png' }, expect: null },
  ],
})
`

describe('the flare-plugin package', () => {
  it('is versioned as this Flare, with the QuickJS and amaro it pins', async () => {
    const manifest = JSON.parse(
      await readFile(path.join(DIST, 'package.json'), 'utf8')
    )
    expect(manifest).toMatchObject({
      name: 'flare-plugin',
      version: pkg.version,
      bin: { 'flare-plugin': 'cli.mjs' },
      types: './index.d.ts',
      dependencies: {
        '@jitl/quickjs-wasmfile-release-sync':
          pkg.dependencies['@jitl/quickjs-wasmfile-release-sync'],
        amaro: pkg.dependencies.amaro,
        'quickjs-emscripten-core': pkg.dependencies['quickjs-emscripten-core'],
      },
    })
    expect(await readFile(path.join(DIST, 'host.mjs'), 'utf8')).toBe(
      await readFile(
        path.join(process.cwd(), 'scripts', 'plugins', 'host.mjs'),
        'utf8'
      )
    )
    expect(await readFile(path.join(DIST, 'index.d.ts'), 'utf8')).toContain(
      `the types of Flare ${pkg.version}'s plugins`
    )
  })

  it('runs every example’s tests with the same results as Run tests', async () => {
    for (const key of EXAMPLES) {
      // react-doctor-disable-next-line react-doctor/async-await-in-loop -- each example in turn, one host
      const example = await readExample(key)
      if (!example.read.ok) throw new Error(key)
      const file = await plugin(`${key}.ts`, example.source)
      const [local, server] = await Promise.all([
        cli('test', file, '--json'),
        runPluginTests({
          code: example.read.code,
          manifest: example.read.manifest,
          settings: {},
          userId: `package-${key}`,
        }),
      ])
      expect(local.code, local.stderr).toBe(0)
      const { plugin: named, sourceHash, ...report } = JSON.parse(local.stdout)
      expect(sourceHash).toBe(example.sourceHash)
      expect(named).toEqual({
        id: example.read.manifest.id,
        name: example.read.manifest.name,
        version: example.read.manifest.version,
      })
      expect(report).toEqual(server)
      expect(report.passed).toBe(example.read.manifest.tests.length)
    }
  })

  it('shows what a failing case got, with its log, and exits with 1', async () => {
    const { code, stdout } = await cli(
      'test',
      await plugin('tag-documents.ts', TAG_DOCUMENTS)
    )
    expect(code).toBe(1)
    expect(stdout).toBe(
      [
        'Tag documents 1.0.0',
        '',
        '  ✗ Tags a PDF',
        '    a.pdf → Tagged document',
        '    Got: Tagged doc',
        '    log: saw a.pdf',
        '  ✓ b.png',
        '',
        'Tests: 1 of 2 failed',
        '',
      ].join('\n')
    )
  })

  it('names a problem with its file and line, as Flare words it', async () => {
    const source = TAG_DOCUMENTS.replace(
      "permissions: ['files:organize']",
      "permissions: ['files:everything']"
    )
    const read = readPlugin(source)
    if (read.ok) throw new Error('expected a problem')
    const [problem] = read.problems
    const { code, stderr } = await cli(
      'test',
      await plugin('everything.ts', source)
    )
    expect(code).toBe(1)
    expect(stderr.trim()).toBe(
      `everything.ts:${problem.line}:${problem.column}: ${problem.message}`
    )
  })

  it('refuses a plugin that needs a newer Flare, as Flare would', async () => {
    const { code, stderr } = await cli(
      'test',
      await plugin(
        'future.ts',
        TAG_DOCUMENTS.replace(
          "version: '1.0.0',",
          "version: '1.0.0',\n  requires: { flare: '99.0' },"
        )
      )
    )
    expect(code).toBe(1)
    expect(stderr).toContain(
      `Needs Flare 99.0 or later. This is Flare ${pkg.version}.`
    )
  })

  it('answers a file it can’t read, or a command it doesn’t have, with 2', async () => {
    expect(await cli('test', 'missing.ts')).toMatchObject({
      code: 2,
      stderr: 'flare-plugin: can’t read missing.ts\n',
    })
    const unknown = await cli('run', 'missing.ts')
    expect(unknown.code).toBe(2)
    expect(unknown.stderr).toMatch(
      /^flare-plugin: run isn’t a command\n\nUsage:/
    )
    expect((await cli()).code).toBe(2)
    expect(await cli('--version')).toMatchObject({
      code: 0,
      stdout: `${pkg.version}\n`,
    })
  })

  it('refuses to bundle anything that needs Flare’s server', async () => {
    await expect(
      bundle(path.join(process.cwd(), 'lib', 'plugins', 'live-calls.ts'), {})
    ).rejects.toThrow(
      /lib\/plugins\/live-calls\.ts imports \S+, which needs Flare's server/
    )
  })
})
