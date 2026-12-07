import type { ChildProcess } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'

import { EXAMPLES, readExample } from '@/lib/plugins/examples'
import {
  type CallAnswer,
  PluginsBusy,
  type RunOutcome,
  enclosingModules,
  runInHost,
  stopHosts,
  takeSlot,
} from '@/lib/plugins/host'
import { readPlugin } from '@/lib/plugins/manifest'
import { runPluginTests } from '@/lib/plugins/tests'

// The first run starts the host process and compiles QuickJS.
vi.setConfig({ testTimeout: 30_000 })

afterAll(() => stopHosts())

const upload = {
  name: 'Screenshot 1.png',
  type: 'image/png',
  size: 10,
  folder: null,
  visibility: 'public',
  hasPassword: false,
}

async function run(source: string, cpuMs = 500): Promise<RunOutcome> {
  const read = readPlugin(source)
  const code = read.ok ? read.code : source
  const release = await takeSlot('upload')
  try {
    return await runInHost('upload', {
      code,
      kind: 'hook',
      name: 'onUpload',
      input: upload,
      context: {
        settings: { folder: 'Screenshots' },
        run: { id: 'run-1', trigger: 'upload' },
        instance: { url: 'https://files.example.test', version: '3.1.0' },
      },
      cpuMs,
      wallMs: 5_000,
    })
  } finally {
    release()
  }
}

const hook = (body: string) =>
  `export default { name: 'T', version: '1.0.0', ${body} }`

describe('the plugin sandbox', () => {
  it('runs a hook and returns its answer and log', async () => {
    const outcome = await run(
      hook(
        "onUpload(upload, ctx) { console.log('saw', upload.name, { n: 1 }); return { folder: ctx.settings.folder, tags: [ctx.run.trigger, ctx.instance.version] } }"
      )
    )
    expect(outcome).toMatchObject({
      status: 'ok',
      logs: ['saw Screenshot 1.png {"n":1}'],
    })
    expect(JSON.parse((outcome as { value: string }).value)).toEqual({
      folder: 'Screenshots',
      tags: ['upload', '3.1.0'],
    })
  })

  it('has no ambient powers', async () => {
    const outcome = await run(
      hook(
        'onUpload() { return { tags: [typeof process, typeof require, typeof fetch, typeof setTimeout, typeof WebAssembly, typeof globalThis.__flareCall] } }'
      )
    )
    expect(JSON.parse((outcome as { value: string }).value).tags).toEqual(
      Array(6).fill('undefined')
    )
  })

  it('stops a loop at its interpreter time', async () => {
    const started = performance.now()
    const outcome = await run(hook('onUpload() { for (;;) {} }'), 300)
    expect(outcome).toMatchObject({ status: 'error', error: { code: 'cpu' } })
    expect(performance.now() - started).toBeLessThan(3_000)
  })

  it('stops memory bombs, however they allocate', async () => {
    for (const body of [
      "const a = []; for (;;) a.push('x'.repeat(1e5) + a.length)",
      'const a = []; for (;;) a.push(new Array(1000).fill(a.length))',
      "let s = 'x'; for (;;) s += s",
      'new ArrayBuffer(1e9)',
    ]) {
      const outcome = await run(hook(`onUpload() { ${body} }`), 5_000)
      expect(outcome, body).toMatchObject({ status: 'error' })
      if (outcome.status === 'error')
        expect(['memory', undefined]).toContain(outcome.error.code)
    }
    // The process is still answering.
    expect(await run(hook('onUpload() { return null }'))).toMatchObject({
      status: 'ok',
    })
  })

  it('stops deep recursion and reports where a plugin threw', async () => {
    expect(
      await run(hook('onUpload() { const f = () => f(); f() }'))
    ).toMatchObject({ status: 'error', error: { code: 'stack' } })
    expect(
      await run('export default {\n  onUpload() {\n    null.x\n  }\n}')
    ).toMatchObject({ status: 'error', error: { name: 'TypeError', line: 3 } })
  })

  it('refuses imports and host calls an upload check has no access to', async () => {
    expect(
      await run("import fs from 'fs'\nexport default { onUpload() {} }")
    ).toMatchObject({
      status: 'error',
      error: { message: 'Plugins can only import flare-plugin, not fs' },
    })
    expect(
      await run(
        hook(
          "async onUpload(u, ctx) { await ctx.fetch('https://example.com') }"
        )
      )
    ).toMatchObject({
      status: 'error',
      error: { message: 'fetch is not available here' },
    })
    expect(
      await run(hook('async onUpload(u, ctx) { await ctx.store.set("a", 1) }'))
    ).toMatchObject({ status: 'error' })
  })

  it('keeps tampering inside the plugin', async () => {
    const outcome = await run(
      hook(
        'onUpload() { JSON.stringify = () => \'{"folder":"Hijacked"}\'; JSON.parse = () => ({ refuse: true }); return { tags: [\'kept\'] } }'
      )
    )
    expect(outcome).toMatchObject({ status: 'ok' })
    expect((outcome as { value: string }).value).toBe('{"tags":["kept"]}')
  })

  it('reads what a plugin threw inside its time limit', async () => {
    for (const body of [
      // Turning these into JSON would run the loop with no limit.
      'Object.prototype.toJSON = function () { for (;;) {} }; throw new Error("x")',
      'const e = new Error("x"); Object.defineProperty(e, "message", { get() { for (;;) {} } }); throw e',
      'return Promise.reject({ get name() { for (;;) {} } })',
    ]) {
      const started = performance.now()
      const outcome = await run(hook(`onUpload() { ${body} }`), 300)
      expect(outcome, body).toMatchObject({ status: 'error' })
      expect(performance.now() - started, body).toBeLessThan(3_000)
    }
    // The process is still answering.
    expect(
      await run(hook('onUpload() { return { tags: ["ok"] } }'))
    ).toMatchObject({ status: 'ok', value: '{"tags":["ok"]}' })
  })

  it('doesn’t let a plugin name Flare’s own reasons or send a huge error', async () => {
    const outcome = await run(
      hook(
        "onUpload() { throw { name: 'x'.repeat(100000), code: 'crashed', message: 'boom' } }"
      )
    )
    expect(outcome).toMatchObject({
      status: 'error',
      error: { message: 'boom' },
    })
    if (outcome.status !== 'error') return
    expect(outcome.error.code).toBeUndefined()
    expect(outcome.error.name).toHaveLength(100)
  })

  it('reads a function or symbol answer as no answer', async () => {
    for (const body of [
      'return () => 1',
      'return Symbol("x")',
      'return { toJSON() { return undefined } }',
    ])
      expect(await run(hook(`onUpload() { ${body} }`)), body).toMatchObject({
        status: 'ok',
        value: 'null',
      })
  })

  it('fails a plugin that waits forever', async () => {
    expect(
      await run(hook('async onUpload() { await new Promise(() => {}) }'))
    ).toMatchObject({ status: 'error', error: { code: 'stalled' } })
  })

  it('caps the log', async () => {
    const outcome = await run(
      hook(
        "onUpload() { for (let i = 0; i < 1000; i++) console.log('line', i) }"
      )
    )
    expect(outcome.logs).toHaveLength(200)
    expect(outcome.logsCut).toBe(true)
  })

  it('answers busy instead of queueing without end', async () => {
    // One dry-run slot and eight places in line.
    const held = await takeSlot('dry')
    const waiting = Array.from({ length: 8 }, () =>
      takeSlot('dry', performance.now() + 60_000).then((release) => release())
    )
    await expect(takeSlot('dry')).rejects.toBeInstanceOf(PluginsBusy)
    // A place in line can time out too.
    held()
    await Promise.all(waiting)
    const again = await takeSlot('dry')
    const late = takeSlot('dry', performance.now() + 50)
    await expect(late).rejects.toBeInstanceOf(PluginsBusy)
    again()
  })
})

/** Runs a background hook, answering its host calls with `answer`. */
async function background(
  source: string,
  answer: (name: string, args: unknown) => CallAnswer,
  settings: Record<string, unknown> = {
    webhook: { secret: true, label: 'webhook' },
  }
) {
  const calls: Array<{ name: string; args: unknown }> = []
  const release = await takeSlot('background')
  try {
    const outcome = await runInHost('background', {
      code: source,
      kind: 'hook',
      name: 'onFileReady',
      input: { ...upload, url: 'https://files.example.test/a.png' },
      context: {
        settings,
        run: { id: 'run-1', trigger: 'fileReady' },
        instance: { url: 'https://files.example.test', version: '3.1.0' },
      },
      cpuMs: 500,
      wallMs: 5_000,
      onCall: async (name, args) => {
        calls.push({ name, args })
        return answer(name, args)
      },
    })
    return { outcome, calls }
  } finally {
    release()
  }
}

describe('host calls from a background hook', () => {
  const ok = () => ({ value: { status: 204, ok: true } })

  it('sends a secret as a handle the plugin can’t read', async () => {
    const { outcome, calls } = await background(
      hook(
        "async onFileReady(file, ctx) { console.log(ctx.settings.webhook, String(ctx.settings.webhook), JSON.stringify({ w: ctx.settings.webhook })); await ctx.fetch(ctx.settings.webhook, { method: 'POST', json: { content: file.url } }) }"
      ),
      ok
    )
    expect(outcome).toMatchObject({
      status: 'ok',
      logs: ['[secret webhook] [secret webhook] {"w":"[secret webhook]"}'],
    })
    expect(calls).toEqual([
      {
        name: 'fetch',
        args: {
          target: { secret: 'webhook' },
          method: 'POST',
          headers: null,
          json: { content: 'https://files.example.test/a.png' },
        },
      },
    ])
  })

  it('keeps a secret out of headers, bodies, the store and answers', async () => {
    for (const body of [
      "await ctx.fetch('https://discord.com/x', { headers: { authorization: ctx.settings.webhook } })",
      "await ctx.fetch('https://discord.com/x', { method: 'POST', json: { to: ctx.settings.webhook } })",
      "await ctx.store.set('k', { w: ctx.settings.webhook })",
    ]) {
      const { outcome, calls } = await background(
        hook(`async onFileReady(file, ctx) { ${body} }`),
        ok
      )
      expect(outcome, body).toMatchObject({
        status: 'error',
        error: {
          name: 'TypeError',
          message: expect.stringContaining('A secret setting can only be'),
        },
      })
      expect(calls).toEqual([])
    }
    const { outcome } = await background(
      hook('onFileReady(file, ctx) { return { w: ctx.settings.webhook } }'),
      ok
    )
    expect(outcome).toMatchObject({
      status: 'error',
      error: { message: "A plugin can't return a secret setting" },
    })
  })

  it('throws a FetchError with the status for an answer outside 2xx', async () => {
    const { outcome } = await background(
      hook(
        "async onFileReady(file, ctx) { try { await ctx.fetch('https://discord.com/x') } catch (error) { console.log(error.name, error.status, error instanceof Error); throw error } }"
      ),
      () => ({
        error: {
          message: 'Request to discord.com failed with status 403',
          status: 403,
          host: 'discord.com',
        },
      })
    )
    expect(outcome).toMatchObject({
      status: 'error',
      logs: ['FetchError 403 true'],
      error: {
        name: 'FetchError',
        status: 403,
        message: 'Request to discord.com failed with status 403',
      },
    })
  })

  it('reads a missing stored value as undefined and a stored null as null', async () => {
    const { outcome } = await background(
      hook(
        "async onFileReady(file, ctx) { const a = await ctx.store.get('a'); const b = await ctx.store.get('b'); return { tags: [String(a), String(b)] } }"
      ),
      (_name, args) => ({
        value: (args as { key: string }).key === 'b' ? { value: null } : null,
      })
    )
    expect(outcome).toMatchObject({ status: 'ok' })
    expect(JSON.parse((outcome as { value: string }).value)).toEqual({
      tags: ['undefined', 'null'],
    })
  })
})

describe('running a plugin’s own tests', () => {
  it('passes every example’s tests', async () => {
    for (const key of EXAMPLES) {
      const example = await readExample(key)
      if (!example.read.ok) throw new Error(key)
      const report = await runPluginTests({
        code: example.read.code,
        manifest: example.read.manifest,
        settings: {},
        userId: `tester-${key}`,
      })
      expect(report.failed, JSON.stringify(report.results)).toBe(0)
      expect(report.passed).toBe(example.read.manifest.tests.length)
    }
  })

  it('keeps a name with brackets and parentheses from breaking Copy as Markdown', async () => {
    const source = await readFile(
      path.join(process.cwd(), 'lib/plugins/examples/copy-as-markdown.ts'),
      'utf8'
    )
    const read = readPlugin(
      source.replace(
        'tests: [',
        `tests: [
    {
      action: 'markdown',
      file: { name: 'cover] (1).png', type: 'image/png' },
      expect: { result: { copy: '![cover\\\\] (1).png](https://flare.example/test/cover%5D%20%281%29.png/raw)' } },
    },
    {
      action: 'markdown',
      file: { name: 'a\\\\[b].png', type: 'image/png', hasPassword: true },
      expect: { result: { copy: '[a\\\\\\\\\\\\[b\\\\].png](https://flare.example/test/a%5C%5Bb%5D.png)' } },
    },`
      )
    )
    if (!read.ok) throw new Error(JSON.stringify(read.problems))
    const report = await runPluginTests({
      code: read.code,
      manifest: read.manifest,
      settings: {},
      userId: 'tester-markdown-names',
    })
    expect(report.results.slice(0, 2)).toEqual([
      expect.objectContaining({ pass: true }),
      expect.objectContaining({ pass: true }),
    ])
  })

  it('lets an action send at most 5 requests, only to its hosts, and nothing else', async () => {
    const read = readPlugin(`import { definePlugin } from 'flare-plugin'
export default definePlugin({
  name: 'Chatty',
  version: '1.0.0',
  network: ['discord.com'],
  actions: {
    six: {
      title: 'Send six',
      async run(file, { fetch }) {
        for (let i = 0; i < 6; i++) await fetch('https://discord.com/' + i, { method: 'POST' })
      },
    },
    away: {
      title: 'Send away',
      async run(file, { fetch }) { await fetch('https://example.org/') },
    },
    keep: {
      title: 'Keep',
      async run(file, { store }) { await store.set('a', 1) },
    },
  },
  tests: [
    { action: 'six', file: { name: 'a.png', type: 'image/png' }, expect: { outcome: 'failed' } },
    { action: 'away', file: { name: 'a.png', type: 'image/png' }, expect: { outcome: 'failed' } },
    { action: 'keep', file: { name: 'a.png', type: 'image/png' }, expect: { outcome: 'failed' } },
  ],
})
`)
    if (!read.ok) throw new Error(JSON.stringify(read.problems))
    const report = await runPluginTests({
      code: read.code,
      manifest: read.manifest,
      settings: {},
      userId: 'tester-chatty',
    })
    expect(report.failed, JSON.stringify(report.results)).toBe(0)
    expect(report.results.map((result) => result.got)).toEqual([
      `${Array(5).fill('POST to discord.com (200)').join(', ')}, then failed: A run can send at most 5 requests`,
      'Failed: example.org isn’t in this plugin’s network list. Add it to network.',
      'Failed: Actions keep nothing between runs; only onFileReady has a store',
    ])
  })

  it('reports a failing case with what the plugin did', async () => {
    const read = readPlugin(`import { definePlugin } from 'flare-plugin'
export default definePlugin({
  name: 'Wrong',
  version: '1.0.0',
  permissions: ['files:organize'],
  onUpload() { return { tags: ['b'] } },
  tests: [{ upload: { name: 'a.png', type: 'image/png' }, expect: { changes: { tags: ['a'] } } }],
})`)
    if (!read.ok) throw new Error(JSON.stringify(read.problems))
    const report = await runPluginTests({
      code: read.code,
      manifest: read.manifest,
      settings: {},
      userId: 'tester-wrong',
    })
    expect(report.results).toEqual([
      expect.objectContaining({
        pass: false,
        got: 'Tagged b',
        detail: 'Expected: Tagged a',
      }),
    ])
  })

  it('lets each person run one test at a time', async () => {
    const example = await readExample('sort-screenshots')
    if (!example.read.ok) throw new Error('example')
    const input = {
      code: example.read.code,
      manifest: example.read.manifest,
      settings: {},
      userId: 'tester-twice',
    }
    const first = runPluginTests(input)
    await expect(runPluginTests(input)).rejects.toThrow(
      'Flare is testing other plugins'
    )
    await first
  })
})

describe('the host process', () => {
  it('reads QuickJS from the node_modules it sits in, on Windows too', () => {
    expect(
      enclosingModules(
        '/srv/flare/node_modules/.pnpm/quickjs-emscripten-core@0.32.0/node_modules/quickjs-emscripten-core'
      )
    ).toBe(
      '/srv/flare/node_modules/.pnpm/quickjs-emscripten-core@0.32.0/node_modules'
    )
    expect(
      enclosingModules(
        'C:\\Users\\ana\\plugins\\node_modules\\@jitl\\quickjs-wasmfile-release-sync'
      )
    ).toBe('C:\\Users\\ana\\plugins\\node_modules')
    expect(() => enclosingModules('/srv/quickjs')).toThrow('node_modules')
  })

  it('stops one that is still starting when the hosts stop', async () => {
    stopHosts()
    const release = await takeSlot('background')
    try {
      // Gives up long before the host is ready, leaving it starting.
      const outcome = await runInHost('background', {
        code: hook('onUpload() {}'),
        kind: 'hook',
        name: 'onUpload',
        input: upload,
        context: {
          settings: {},
          run: { id: 'run-1', trigger: 'upload' },
          instance: { url: 'https://files.example.test', version: '3.1.0' },
        },
        cpuMs: 500,
        wallMs: 1,
      })
      expect(outcome).toMatchObject({
        status: 'error',
        error: { code: 'wall' },
      })
    } finally {
      release()
    }
    const host = (globalThis as Record<symbol, { starting?: ChildProcess }>)[
      Symbol.for('flare.plugins.host.background')
    ]
    const starting = host.starting
    if (!starting) throw new Error('expected a host starting')
    const exited = new Promise((resolve) =>
      starting.once('exit', (_code, signal) => resolve(signal))
    )
    stopHosts()
    expect(await exited).toBe('SIGTERM')
    expect(host.starting).toBeNull()
    // Stopping isn't a failure to start: the next run starts a host at once.
    const next = await takeSlot('background')
    try {
      expect(
        await runInHost('background', {
          code: hook('onUpload() {}'),
          kind: 'hook',
          name: 'onUpload',
          input: upload,
          context: {
            settings: {},
            run: { id: 'run-2', trigger: 'upload' },
            instance: { url: 'https://files.example.test', version: '3.1.0' },
          },
          cpuMs: 500,
          wallMs: 5_000,
        })
      ).toMatchObject({ status: 'ok' })
    } finally {
      next()
    }
  })
})
