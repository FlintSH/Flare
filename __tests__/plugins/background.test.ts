import { type Server, createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { valuesFor } from '@/components/plugins/settings-draft'

import { renderAccountEmail } from '@/lib/email/templates'
import { retryDelayMs } from '@/lib/plugins/background'
import { DryCalls } from '@/lib/plugins/calls'
import { runEnding } from '@/lib/plugins/endings'
import { readExample } from '@/lib/plugins/examples'
import {
  CallRefused,
  FetchFailed,
  type RequestRecord,
  checkRequest,
  pluginFetch,
  retryAfterMs,
  scrubSecrets,
} from '@/lib/plugins/fetch'
import type { RunOutcome } from '@/lib/plugins/host'
import { BACKGROUND } from '@/lib/plugins/limits'
import { readPlugin } from '@/lib/plugins/manifest'
import { powers } from '@/lib/plugins/policy'
import { describeCase, judgeCase } from '@/lib/plugins/results'
import {
  SettingsInvalid,
  readSettings,
  secretValues,
  settingsForRun,
  settingsForView,
} from '@/lib/plugins/settings'

// Requests to `local.origin` go to a server on this machine, as if it were
// the public host named; anything else takes the real path.
const local = vi.hoisted(() => ({
  origin: '',
  /** Runs while the address is looked up. */
  resolving: null as null | (() => void),
}))
vi.mock('@/lib/integrations/security', async (original) => {
  const actual = await original<typeof import('@/lib/integrations/security')>()
  return {
    ...actual,
    resolveWebhookTarget: async (
      value: string,
      options?: { allowPrivate?: boolean }
    ) => {
      if (!local.origin) return actual.resolveWebhookTarget(value, options)
      local.resolving?.()
      const url = new URL(value)
      return {
        url: new URL(`${url.pathname}${url.search}`, local.origin),
        address: { address: '127.0.0.1', family: 4 },
      }
    },
  }
})

beforeAll(() => {
  vi.stubEnv('NEXTAUTH_SECRET', 'test-secret-for-plugins-at-least-32-chars')
  vi.stubEnv('FLARE_EMAIL_ENCRYPTION_KEY', '')
  vi.stubEnv('FLARE_EMAIL_ENCRYPTION_KEY_FILE', '')
})

const plugin = (body: string) =>
  `import { definePlugin } from 'flare-plugin'\nexport default definePlugin({\n  name: 'Test',\n  version: '1.0.0',\n${body}\n})\n`

const problem = (source: string) => {
  const read = readPlugin(source)
  if (read.ok) throw new Error('Expected a problem')
  return read.problems[0].message
}

describe('a background hook’s manifest', () => {
  it('reads the Discord example with its network and secret', async () => {
    const example = await readExample('post-to-discord')
    expect(example.read.ok).toBe(true)
    if (!example.read.ok) return
    expect(example.read.manifest).toMatchObject({
      hooks: ['onFileReady'],
      network: ['discord.com'],
      settings: { webhook: { type: 'secret', required: true } },
    })
  })

  it('ties secrets, network and fetch to onFileReady', () => {
    expect(
      problem(
        plugin(
          "  settings: { hook: { type: 'secret', label: 'Hook' } },\n  onFileReady() {},"
        )
      )
    ).toBe(
      'settings.hook: a secret is a URL fetch sends to, so name its host in network'
    )
    expect(
      problem(plugin("  network: ['discord.com'],\n  onUpload() {},"))
    ).toBe('network: only onFileReady and actions can fetch')
    expect(
      problem(
        plugin("  network: ['https://discord.com'],\n  onFileReady() {},")
      )
    ).toContain('Name each host exactly')
    expect(
      problem(plugin("  network: ['*.discord.com'],\n  onFileReady() {},"))
    ).toContain('Name each host exactly')
    expect(
      problem(
        plugin(
          "  network: ['discord.com', 'discord.com'],\n  onFileReady() {},"
        )
      )
    ).toBe('network lists a host twice')
  })

  it('reads each test case by its shape', () => {
    expect(
      problem(
        plugin(
          "  onUpload() {},\n  tests: [{ file: { name: 'a.png', type: 'image/png' }, expect: null }],"
        )
      )
    ).toBe('tests: a case with file needs onFileReady')
    expect(
      problem(
        plugin(
          "  onFileReady() {},\n  tests: [{ file: { name: 'a.png', type: 'image/png' }, refuse: true, expect: null }],"
        )
      )
    ).toContain('unknown field refuse')
    expect(
      problem(
        plugin(
          "  onFileReady() {},\n  tests: [{ file: { name: 'a.png', type: 'image/png' }, expect: { changes: { name: 'b.png' } } }],"
        )
      )
    ).toContain('unknown field name')
  })

  it('says what it can do in the words the host enforces', () => {
    expect(
      powers(['onFileReady'], ['files:organize'], ['discord.com', 'x.com'])
    ).toEqual([
      {
        trigger: 'onFileReady',
        title: 'After each new file is ready, in the background',
        lines: [
          'Sees the name, type, size, folder and visibility of each new file, and its link if anyone with the link can open it',
          'Can send these details to discord.com and x.com',
          'Can tag and move it (not into shared folders)',
          'Keeps its own data for each person',
        ],
      },
    ])
    // Nothing to send to, no line saying it sends.
    expect(powers(['onFileReady'], [])[0].lines).not.toContain(
      expect.stringContaining('send')
    )
  })
})

describe('secret settings', () => {
  const fields = {
    webhook: { type: 'secret' as const, label: 'Webhook', required: true },
    imagesOnly: {
      type: 'boolean' as const,
      label: 'Only images',
      default: true,
    },
  }
  const network = ['discord.com']
  const url = 'https://discord.com/api/webhooks/1/abc'

  it('keeps only an https URL on a granted host, encrypted', () => {
    for (const [value, reason] of [
      ['http://discord.com/api/webhooks/1/abc', 'starting with https://'],
      ['https://example.com/hook', 'not example.com'],
      ['https://discord.com:8443/hook', 'without a port'],
      ['https://user:pass@discord.com/hook', 'user name or password'],
      ['', 'enter a URL'],
    ])
      expect(() =>
        readSettings(fields, {}, { webhook: value }, network)
      ).toThrow(
        expect.objectContaining({ message: expect.stringContaining(reason) })
      )
    expect(() => readSettings(fields, {}, { webhook: 42 }, network)).toThrow(
      SettingsInvalid
    )
    const saved = readSettings(fields, {}, { webhook: url }, network)
    expect(JSON.stringify(saved)).not.toContain('discord.com')
    expect(secretValues(fields, saved)).toEqual({ webhook: url })
    expect(settingsForView(fields, saved)).toEqual({
      webhook: true,
      imagesOnly: true,
    })
    expect(settingsForRun(fields, saved)).toEqual({
      webhook: { secret: true, label: 'webhook' },
      imagesOnly: true,
    })
    // Left out, a saved secret stays.
    expect(
      readSettings(fields, saved, { imagesOnly: false }, network)
    ).toMatchObject({ webhook: saved.webhook, imagesOnly: false })
  })

  it('sends a secret from the form only when someone typed one', () => {
    const rows = [{ name: 'webhook', field: fields.webhook, value: true }]
    expect(valuesFor(rows, { webhook: '' })).toEqual({})
    expect(valuesFor(rows, { webhook: ` ${url} ` })).toEqual({ webhook: url })
  })

  it('takes a secret’s value out of anything a run keeps', () => {
    const secrets = { webhook: url }
    expect(
      scrubSecrets(`posting to ${url} and ${encodeURIComponent(url)}`, secrets)
    ).toBe('posting to [secret webhook] and [secret webhook]')
  })
})

describe('fetch', () => {
  const context = (requests: RequestRecord[] = []) => ({
    network: ['discord.com', '127.0.0.1', 'localhost'],
    secrets: { webhook: 'https://discord.com/api/webhooks/1/abc' },
    requests,
  })
  const refused = (args: Parameters<typeof checkRequest>[0]) => {
    try {
      checkRequest(args, context())
    } catch (error) {
      expect(error).toBeInstanceOf(CallRefused)
      return (error as Error).message
    }
    throw new Error('Expected a refusal')
  }

  it('refuses what would change where or how a request goes', () => {
    expect(refused({ target: { url: 'https://example.com/' } })).toBe(
      'example.com isn’t in this plugin’s network list. Add it to network.'
    )
    expect(refused({ target: { url: 'http://discord.com/' } })).toBe(
      'fetch only sends over https://'
    )
    expect(refused({ target: { url: 'https://discord.com:444/' } })).toBe(
      'fetch only uses the default HTTPS port'
    )
    expect(refused({ target: { url: 'https://a:b@discord.com/' } })).toBe(
      'fetch URLs can’t carry a user name or password'
    )
    expect(refused({ target: { secret: 'other' } })).toBe(
      'settings.other has no value'
    )
    for (const name of ['Host', 'Content-Length', 'Proxy-Authorization'])
      expect(
        refused({
          target: { url: 'https://discord.com/' },
          headers: { [name]: 'x' },
        })
      ).toContain(`can’t set the ${name} header`)
    expect(
      refused({
        target: { url: 'https://discord.com/' },
        headers: { 'x-a': 'one\r\nx-b: two' },
      })
    ).toBe('The x-a header’s value isn’t allowed')
    expect(
      refused({ target: { url: 'https://discord.com/' }, body: 'x' })
    ).toBe('A GET request has no body')
    expect(
      refused({ target: { url: 'https://discord.com/' }, method: 'TRACE' })
    ).toBe('fetch can’t send TRACE requests')
    expect(
      refused({
        target: { url: 'https://discord.com/' },
        method: 'POST',
        body: 'x'.repeat(256 * 1024 + 1),
      })
    ).toBe('A request body can be at most 256 KB')
    const full = Array.from(
      { length: BACKGROUND.requests },
      (): RequestRecord => ({ method: 'GET', host: 'discord.com', status: 200 })
    )
    expect(() =>
      checkRequest({ target: { url: 'https://discord.com/' } }, context(full))
    ).toThrow(`A run can send at most ${BACKGROUND.requests} requests`)
  })

  it('counts requests in flight together against the limit', async () => {
    const sent = (count: number) =>
      Array.from({ length: count }, (): RequestRecord => ({
        method: 'GET',
        host: 'discord.com',
        status: 200,
      }))
    // A private address fails at once, after the limit is checked.
    const call = { target: { url: 'https://127.0.0.1/' } }
    const slow = () => new Promise<void>((resolve) => setTimeout(resolve, 20))
    const requests = sent(4)
    const results = await Promise.allSettled(
      Array.from({ length: 4 }, () =>
        pluginFetch(call, { ...context(requests), limit: 5, beforeSend: slow })
      )
    )
    expect(requests).toHaveLength(5)
    expect(
      results.filter(
        (result) =>
          result.status === 'rejected' && result.reason instanceof CallRefused
      )
    ).toHaveLength(3)
    // Without a check before sending, calls in the same tick count too.
    const background = sent(BACKGROUND.requests - 1)
    await Promise.allSettled(
      Array.from({ length: 4 }, () => pluginFetch(call, context(background)))
    )
    expect(background).toHaveLength(BACKGROUND.requests)
  })

  it('never sends to a private address, whatever the webhook setting says', async () => {
    vi.stubEnv('FLARE_WEBHOOK_ALLOW_PRIVATE_NETWORK', 'true')
    for (const url of ['https://127.0.0.1/', 'https://localhost/']) {
      const requests: RequestRecord[] = []
      await expect(
        pluginFetch({ target: { url } }, context(requests))
      ).rejects.toBeInstanceOf(FetchFailed)
      expect(requests).toEqual([
        expect.objectContaining({ status: null, error: 'address' }),
      ])
    }
    vi.unstubAllEnvs()
    vi.stubEnv('NEXTAUTH_SECRET', 'test-secret-for-plugins-at-least-32-chars')
  })

  describe('sending', () => {
    let server: Server
    let seen: Array<{
      method: string
      path: string
      body: string
      headers: Record<string, unknown>
    }> = []
    let answer = { status: 204, headers: {} as Record<string, string> }

    beforeAll(async () => {
      server = createServer(async (request, response) => {
        let body = ''
        for await (const chunk of request) body += chunk.toString()
        seen.push({
          method: request.method ?? '',
          path: request.url ?? '',
          body,
          headers: request.headers,
        })
        if (request.url === '/redirect') {
          response.writeHead(302, { location: '/elsewhere' })
          response.end()
          return
        }
        response.writeHead(answer.status, answer.headers)
        response.end('not kept')
      })
      await new Promise<void>((resolve) => server.listen(0, resolve))
      return () => new Promise<void>((resolve) => server.close(() => resolve()))
    })

    afterEach(() => {
      local.origin = ''
      local.resolving = null
      seen = []
      answer = { status: 204, headers: {} }
    })

    const send = (args: Parameters<typeof pluginFetch>[0]) => {
      local.origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
      const requests: RequestRecord[] = []
      return pluginFetch(args, { ...context(requests) }).then((result) => ({
        result,
        requests,
      }))
    }

    it('checks once more after the address is found, and leaves out a request it stops', async () => {
      local.origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
      // The file changes while the address is looked up.
      let changed = false
      local.resolving = () => {
        changed = true
      }
      const requests: RequestRecord[] = [
        { method: 'POST', host: 'discord.com', status: 204 },
      ]
      await expect(
        pluginFetch(
          { target: { url: 'https://discord.com/api/webhooks/1/abc' } },
          {
            ...context(requests),
            limit: 5,
            beforeSend: async () => {
              if (changed)
                throw new CallRefused('harbour.png changed. Try again.')
            },
          }
        )
      ).rejects.toThrow('harbour.png changed. Try again.')
      expect(seen).toEqual([])
      expect(requests).toHaveLength(1)
    })

    it('sends to a secret URL with the plugin’s JSON and Flare’s own headers', async () => {
      const { result, requests } = await send({
        target: { secret: 'webhook' },
        method: 'post',
        headers: { 'X-Thing': 'yes' },
        json: { content: 'hello' },
      })
      expect(result).toEqual({ status: 204, host: 'discord.com' })
      expect(seen).toEqual([
        expect.objectContaining({
          method: 'POST',
          path: '/api/webhooks/1/abc',
          body: '{"content":"hello"}',
          headers: expect.objectContaining({
            'content-type': 'application/json',
            'user-agent': 'Flare-Plugins/1',
            'x-thing': 'yes',
          }),
        }),
      ])
      expect(requests).toEqual([
        { method: 'POST', host: 'discord.com', status: 204, bytes: 0 },
      ])
    })

    it('hands back a 429’s Retry-After and doesn’t follow redirects', async () => {
      answer = { status: 429, headers: { 'retry-after': '120' } }
      expect(
        (await send({ target: { url: 'https://discord.com/x' } })).result
      ).toEqual({ status: 429, host: 'discord.com', retryAfterMs: 120_000 })
      const redirected = await send({
        target: { url: 'https://discord.com/redirect' },
      })
      expect(redirected.result).toEqual({ status: 302, host: 'discord.com' })
      expect(seen.map((request) => request.path)).toEqual(['/x', '/redirect'])
    })

    it('caps a Retry-After at two hours', () => {
      expect(retryAfterMs('86400')).toBe(BACKGROUND.maxRetryAfterMs)
      expect(retryAfterMs('soon')).toBeUndefined()
      expect(retryAfterMs(undefined)).toBeUndefined()
    })
  })
})

describe('how a background run ends', () => {
  const error = (
    error: Partial<{ name: string; status: number; code: string }>
  ): RunOutcome => ({
    status: 'error',
    error: { name: 'Error', message: 'x', ...error },
    logs: [],
    logsCut: false,
    cpuMs: 1,
  })
  const calls = { refused: false }

  it('fails at once only when trying again can’t help', () => {
    expect(
      runEnding(
        { status: 'ok', value: null, logs: [], logsCut: false, cpuMs: 1 },
        calls
      )
    ).toEqual({ status: 'done' })
    expect(
      runEnding(
        { status: 'missing', logs: [], logsCut: false, cpuMs: 1 },
        calls
      )
    ).toEqual({ status: 'failed', code: 'missing' })
    expect(runEnding(error({ name: 'Fail' }), calls)).toEqual({
      status: 'failed',
      code: 'fail',
    })
    for (const status of [400, 401, 403, 404, 410])
      expect(runEnding(error({ name: 'FetchError', status }), calls)).toEqual({
        status: 'failed',
        code: 'http',
      })
    for (const status of [408, 429, 500, 503])
      expect(
        runEnding(error({ name: 'FetchError', status }), calls).status
      ).toBe('retry')
    expect(runEnding(error({}), { refused: true })).toEqual({
      status: 'failed',
      code: 'refused',
    })
    expect(runEnding(error({ code: 'wall' }), calls)).toEqual({
      status: 'retry',
      code: 'wall',
    })
    expect(
      runEnding(error({ name: 'FetchError', status: 429 }), {
        refused: false,
        retryAfterMs: 600_000,
      })
    ).toEqual({ status: 'retry', code: 'error', afterMs: 600_000 })
  })

  it('backs off like webhooks and never retries before Retry-After', () => {
    expect([1, 2, 3, 4].map((attempt) => retryDelayMs(attempt))).toEqual([
      60_000, 300_000, 1_800_000, 7_200_000,
    ])
    expect(retryDelayMs(1, 600_000)).toBe(600_000)
    expect(retryDelayMs(3, 600_000)).toBe(1_800_000)
  })
})

describe('a background run simulated for a test', () => {
  const view = {
    name: 'a.png',
    type: 'image/png',
    size: 10,
    folder: null,
    visibility: 'public' as const,
    hasPassword: false,
  }
  const simulated = (permissions: string[] = ['files:organize']) =>
    new DryCalls(
      {
        plugin: {
          id: 'test',
          name: 'Test',
          permissions: permissions as never,
          network: ['discord.com'],
        },
        storeGen: 0,
        actor: { id: 'test', name: null },
        fileId: 'test',
        view,
        secrets: { webhook: 'https://discord.com/api/webhooks/1/abc' },
      },
      { respond: { 'discord.com': 503 } }
    )

  it('answers with the status the case names, sending nothing', async () => {
    const calls = simulated()
    expect(
      await calls.answer('fetch', {
        target: { secret: 'webhook' },
        method: 'POST',
        json: { a: 1 },
      })
    ).toEqual({
      error: {
        message: 'Request to discord.com failed with status 503',
        status: 503,
        host: 'discord.com',
      },
    })
    expect(calls.requests).toEqual([
      { method: 'POST', host: 'discord.com', status: 503 },
    ])
    expect(
      await calls.answer('fetch', { target: { url: 'https://example.com/' } })
    ).toEqual({
      error: {
        message:
          'example.com isn’t in this plugin’s network list. Add it to network.',
      },
    })
    expect(calls.refused).toBe(true)
  })

  it('keeps a throwaway store with the live limits', async () => {
    const calls = simulated()
    expect(await calls.answer('store.get', { key: 'seen' })).toEqual({
      value: null,
    })
    await calls.answer('store.set', { key: 'seen', value: [1] })
    expect(await calls.answer('store.get', { key: 'seen' })).toEqual({
      value: { value: [1] },
    })
    expect(
      await calls.answer('store.set', { key: 'x'.repeat(201), value: 1 })
    ).toEqual({
      error: { message: 'A store key is a string of 1 to 200 characters' },
    })
    expect(
      await calls.answer('store.set', {
        key: 'big',
        value: 'x'.repeat(1024 * 1024),
      })
    ).toEqual({
      error: {
        message: 'The store is full: it keeps at most 1 MB for each person',
      },
    })
  })

  it('checks a change as a live run would, without making it', async () => {
    const calls = simulated()
    expect(
      await calls.answer('file.update', { tags: ['posted'], folder: 'Shared' })
    ).toEqual({ value: null })
    expect(calls.applied).toEqual({ tags: ['posted'], folder: 'Shared' })
    expect(await calls.answer('file.update', { name: 'b.png' })).toEqual({
      error: { message: expect.stringContaining('name') },
    })
    expect(
      await simulated([]).answer('file.update', { visibility: 'private' })
    ).toEqual({ error: { message: expect.stringContaining('files:share') } })
  })

  it('keeps every change of updates called together', async () => {
    const calls = simulated()
    await Promise.all([
      calls.answer('file.update', { tags: ['posted'] }),
      calls.answer('file.update', { folder: 'Shared' }),
    ])
    expect(calls.applied).toEqual({ tags: ['posted'], folder: 'Shared' })
  })
})

describe('an onFileReady test case', () => {
  const test = {
    file: { name: 'a.png', type: 'image/png' },
    respond: { 'discord.com': 429 },
    settings: { webhook: 'https://discord.com/api/webhooks/1/abc' },
    expect: { outcome: 'retry' as const },
  }
  const fields = {
    webhook: { type: 'secret' as const, label: 'Webhook' },
  }
  const background = (
    ending: { status: 'done' } | { status: 'retry'; code: string },
    requests: RequestRecord[] = []
  ) => ({
    status: 'background' as const,
    ending,
    requests,
    changes: {},
    logs: [],
  })

  it('is described without the secret it stands in for', () => {
    expect(describeCase(test, fields)).toEqual({
      name: 'a.png',
      input: 'a.png, with Webhook set, discord.com answers 429',
      expected: 'Retried',
    })
    expect(
      describeCase(
        {
          file: test.file,
          expect: { requests: [{ method: 'POST', host: 'discord.com' }] },
        },
        fields
      ).expected
    ).toBe('POST to discord.com, done')
    expect(
      describeCase({ file: test.file, expect: null }, fields).expected
    ).toBe('Nothing sent, no change')
    expect(
      describeCase(
        { file: test.file, settings: { imagesOnly: false }, expect: null },
        {
          ...fields,
          imagesOnly: { type: 'boolean', label: 'Only images', default: true },
        }
      ).input
    ).toBe('a.png, with Only images off')
  })

  it('is judged on how it ended, what it sent and what it changed', () => {
    const sent = [{ method: 'POST', host: 'discord.com', status: 429 }]
    expect(
      judgeCase(test, background({ status: 'retry', code: 'error' }, sent))
    ).toMatchObject({ pass: true, got: 'POST to discord.com (429), retried' })
    expect(judgeCase(test, background({ status: 'done' }, sent))).toMatchObject(
      { pass: false, detail: 'Expected it to end retried' }
    )
    expect(
      judgeCase(
        { file: test.file, expect: null },
        background({ status: 'done' }, sent)
      )
    ).toMatchObject({
      pass: false,
      detail: 'Expected nothing sent and no change',
    })
    expect(
      judgeCase(
        {
          file: test.file,
          expect: { requests: [{ method: 'PUT', host: 'discord.com' }] },
        },
        background({ status: 'done' }, [
          { method: 'POST', host: 'discord.com', status: 204 },
        ])
      )
    ).toMatchObject({ pass: false, detail: 'Expected: PUT to discord.com' })
  })
})

describe('the notice when a plugin fails', () => {
  const config = {
    fromName: 'Flare',
    branding: {
      instanceName: 'Flare',
      subjectPrefix: '',
      introText: '',
      footer: '',
      supportAddress: '',
      accentColor: '#f97316',
      logoUrl: '',
    },
  } as never

  it('names the plugin and links to it, with no single-use warning', () => {
    const message = renderAccountEmail(config, {
      kind: 'plugin_paused',
      recipient: 'admin@example.test',
      pluginName: 'Post to Discord',
      url: 'https://files.example.test/dashboard/plugins?plugin=p1',
    })
    expect(message.subject).toBe('Post to Discord paused itself')
    expect(message.text).toContain('failed 10 times in a row')
    expect(message.text).toContain('/dashboard/plugins?plugin=p1')
    expect(message.text).not.toContain('single-use')
    expect(message.html).not.toContain('single-use')
    // Without the instance's address there's no link, and no error.
    expect(
      renderAccountEmail(config, {
        kind: 'plugin_failing',
        recipient: 'admin@example.test',
        pluginName: 'Block file types',
      }).text
    ).toContain("isn't checking uploads")
  })
})
