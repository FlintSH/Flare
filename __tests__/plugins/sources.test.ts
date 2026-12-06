import { beforeEach, describe, expect, it, vi } from 'vitest'

const web = vi.hoisted(() => ({
  answers: [] as Array<
    | { status: number; headers?: Record<string, string>; body?: Buffer }
    | { fail: 'timeout' | 'too-large' | 'network' }
  >,
  private: new Set<string>(),
  sent: [] as Array<{
    url: URL
    keepBody?: boolean
    maxResponseBytes?: number
  }>,
}))

vi.mock('@/lib/integrations/security', async (original) => {
  const real = await original<typeof import('@/lib/integrations/security')>()
  return {
    ...real,
    resolveWebhookTarget: async (value: string) => {
      const url = new URL(value)
      if (web.private.has(url.hostname))
        throw new real.WebhookTargetError('private')
      return { url, address: { address: '203.0.113.10', family: 4 } }
    },
  }
})
vi.mock('@/lib/integrations/transport', async (original) => {
  const real = await original<typeof import('@/lib/integrations/transport')>()
  return {
    ...real,
    sendPinned: async (request: (typeof web.sent)[number]) => {
      web.sent.push(request)
      const answer = web.answers.shift()
      if (!answer) throw new Error('No answer left')
      if ('fail' in answer) throw new real.TransportError(answer.fail, 'x')
      return { headers: {}, bytes: 0, ...answer }
    },
  }
})

const { LinkProblem, checkLink, fetchSource } =
  await import('@/lib/plugins/sources')

const text = (value: string) => ({ status: 200, body: Buffer.from(value) })
const moved = (location: string, status = 302) => ({
  status,
  headers: { location },
})

beforeEach(() => {
  web.answers = []
  web.private.clear()
  web.sent = []
})

describe('checkLink', () => {
  it('takes an HTTPS link and drops its fragment', () => {
    expect(checkLink('  https://a.example/p.ts#top ').href).toBe(
      'https://a.example/p.ts'
    )
  })

  it.each([
    ['not a link', 'Enter the full link to a plugin, starting with https://.'],
    ['http://a.example/p.ts', 'Use a link that starts with https://.'],
    ['ftp://a.example/p.ts', 'Use a link that starts with https://.'],
    [
      'https://a.example/p.ts?token=1',
      'Use a public link without ?…, or download the file and choose it.',
    ],
    [
      'https://a.example/p.ts?',
      'Use a public link without ?…, or download the file and choose it.',
    ],
    [
      'https://me:pw@a.example/p.ts',
      'Use a public link without ?…, or download the file and choose it.',
    ],
    [`https://a.example/${'a'.repeat(2100)}`, 'This link is too long.'],
  ])('refuses %s', (link, message) => {
    expect(() => checkLink(link)).toThrow(new LinkProblem(message))
  })
})

describe('fetchSource', () => {
  const link = new URL('https://a.example/p.ts')

  it('reads a plugin, keeping the body within 1 MB', async () => {
    web.answers.push(text('﻿export default 1'))
    expect(await fetchSource(link)).toEqual({
      source: 'export default 1',
      host: 'a.example',
    })
    expect(web.sent[0]).toMatchObject({
      keepBody: true,
      maxResponseBytes: 1024 * 1024,
    })
  })

  it('follows up to 3 redirects, naming the host it ended on', async () => {
    web.answers.push(
      moved('/next', 301),
      moved('https://b.example/signed?sig=1', 307),
      moved('https://c.example/p.ts', 308),
      text('x')
    )
    expect(await fetchSource(link)).toEqual({
      source: 'x',
      host: 'a.example',
      via: 'c.example',
    })
    expect(web.sent.map((request) => request.url.href)).toEqual([
      'https://a.example/p.ts',
      'https://a.example/next',
      'https://b.example/signed?sig=1',
      'https://c.example/p.ts',
    ])
  })

  it('stops at a fourth redirect', async () => {
    for (let hop = 0; hop < 4; hop++) web.answers.push(moved(`/${hop}`))
    await expect(fetchSource(link)).rejects.toThrow(
      'This link redirects too many times.'
    )
  })

  it.each([
    [
      'http://b.example/p.ts',
      'a.example redirects somewhere Flare won’t follow.',
    ],
    [
      'https://me:pw@b.example/',
      'a.example redirects somewhere Flare won’t follow.',
    ],
  ])('refuses a redirect to %s', async (location, message) => {
    web.answers.push(moved(location))
    await expect(fetchSource(link)).rejects.toThrow(message)
  })

  it('refuses a redirect without a location', async () => {
    web.answers.push({ status: 302 })
    await expect(fetchSource(link)).rejects.toThrow(
      'a.example redirects somewhere Flare won’t follow.'
    )
  })

  it('checks every hop against private addresses', async () => {
    web.private.add('internal.example')
    web.answers.push(moved('https://internal.example/p.ts'))
    await expect(fetchSource(link)).rejects.toThrow(
      'Flare can only fetch plugins from public addresses, and internal.example isn’t one.'
    )
    expect(web.sent).toHaveLength(1)
  })

  it.each([
    [{ status: 404 }, 'a.example answered 404.'],
    [{ fail: 'too-large' as const }, 'This plugin is larger than 1 MB.'],
    [{ fail: 'timeout' as const }, 'a.example didn’t answer in time.'],
    [{ fail: 'network' as const }, 'Flare couldn’t reach a.example.'],
    [
      { status: 200, body: Buffer.from([0xff, 0xfe, 0x00]) },
      'This link isn’t a text file.',
    ],
  ])('explains %o', async (answer, message) => {
    web.answers.push(answer)
    await expect(fetchSource(link)).rejects.toThrow(new LinkProblem(message))
  })
})
