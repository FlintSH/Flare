import { keepPage, reusedPage } from '@/server/html/page-reuse'
import { renderFileSharePage } from '@/server/html/share-file'
import * as shell from '@/server/html/shell'
import { hashSync } from 'bcryptjs'
import { gunzipSync } from 'node:zlib'
import { type MockInstance, beforeEach, describe, expect, it, vi } from 'vitest'

import { configureAuditWriter } from '@/lib/audit'
import type { FlareConfig } from '@/lib/config'

const mocks = vi.hoisted(() => ({
  file: null as Record<string, unknown> | null,
  config: undefined as unknown,
  session: null as unknown,
  countView: vi.fn(),
}))

const image = {
  id: 'reused-image',
  name: 'Lisbon rooftops.png',
  urlPath: '/owner/lisbon-rooftops.png',
  visibility: 'PUBLIC',
  password: null as string | null,
  userId: 'owner-account-id',
  mimeType: 'image/png',
  size: 1.5,
  views: 0,
  uploadedAt: new Date('2026-10-01T00:00:00Z'),
  path: 'uploads/owner/lisbon-rooftops.png',
  uploadOptions: null as null | Record<string, unknown>,
  folderId: null as string | null,
  user: { name: 'Alex Rivera', image: null, preferences: {} as object },
}
const folderToken = 'shared-folder-token-12345'
const card = (description: string) => ({
  embed: { mode: 'rich', design: 'custom', title: 'A file', description },
})

vi.mock('@/lib/auth', () => ({ getAccessSession: async () => mocks.session }))
vi.mock('@/lib/permissions/server', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getUserAccess: async () => ({ permissions: ['files.share'] }),
}))
vi.mock('@/lib/files/delivery', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  countView: mocks.countView,
}))
vi.mock('@/lib/database/prisma', () => ({
  prisma: {
    file: { findUnique: async () => mocks.file },
    user: { findUnique: async () => null },
    vaultFolder: {
      findUnique: async () => ({ id: 'folder-1', name: 'Holiday' }),
    },
  },
}))
vi.mock('@/lib/config', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/config')>()
  const read = async () => mocks.config ?? actual.DEFAULT_CONFIG
  return { ...actual, getConfig: read, getConfigOrDefaults: read }
})

/** How often a page was drawn; each test starts at 0. */
let drawn: MockInstance

async function visit(headers: Record<string, string> = {}, query = '') {
  const response = await renderFileSharePage(
    new Request(`http://share.example/owner/lisbon-rooftops.png${query}`, {
      headers: { 'accept-encoding': 'gzip', ...headers },
    }),
    { userUrlId: 'owner', filename: 'lisbon-rooftops.png' }
  )
  const body = Buffer.from(await response.arrayBuffer())
  const gzipped = response.headers.get('content-encoding') === 'gzip'
  return {
    status: response.status,
    headers: Object.fromEntries(response.headers),
    html: (gzipped ? gunzipSync(body) : body).toString(),
  }
}

/** Saves settings the way `getConfig` hands them out: a new shared object. */
async function saveSharing(sharing: Record<string, unknown>) {
  const { DEFAULT_CONFIG } = await import('@/lib/config')
  const config = structuredClone(DEFAULT_CONFIG) as FlareConfig
  Object.assign(config.settings.customization.published.sharing, sharing)
  mocks.config = config
}

beforeEach(async () => {
  configureAuditWriter(async () => undefined)
  mocks.file = image
  mocks.session = null
  await saveSharing({})
  mocks.countView.mockClear()
  drawn = vi.spyOn(shell, 'renderZeroJsDocument')
})

describe('reusing a finished share page', () => {
  it('draws a public page once and counts every visit', async () => {
    const first = await visit()
    mocks.file = { ...image, views: 1 }
    const second = await visit()

    expect(drawn).toHaveBeenCalledTimes(1)
    expect(second).toEqual(first)
    expect(second.html).toContain('Lisbon rooftops.png')
    expect(second.headers).toMatchObject({
      'content-encoding': 'gzip',
      vary: 'User-Agent, Accept-Encoding',
    })
    expect(mocks.countView).toHaveBeenCalledTimes(2)
  })

  it.each([
    ['the owner’s card', () => {}, card('Seen {{ views }} times')],
    [
      'the instance’s card',
      () => saveSharing({ descriptionTemplate: 'Seen {{ views }} times' }),
      {},
    ],
  ])('shows the current view count in %s', async (_, save, preferences) => {
    await save()
    for (const views of [4, 5, 6]) {
      mocks.file = { ...image, views, user: { ...image.user, preferences } }
      expect((await visit()).html).toContain(`Seen ${views} times`)
    }
  })

  it('shows every change at the next visit', async () => {
    const soon = new Date(Date.now() + 3_600_000).toISOString()
    const states: [string, () => unknown][] = [
      ['renamed', () => (mocks.file = { ...image, name: 'Porto.png' })],
      [
        'owner renamed',
        () => (mocks.file = { ...image, user: { ...image.user, name: 'Sam' } }),
      ],
      [
        'expiry set',
        () => (mocks.file = { ...image, uploadOptions: { expiresAt: soon } }),
      ],
      [
        'layout chosen',
        () =>
          (mocks.file = { ...image, uploadOptions: { shareStyle: 'minimal' } }),
      ],
      ['settings saved', () => saveSharing({ showUploader: false })],
    ]
    const pages = new Set([(await visit()).html])
    for (const [name, change] of states) {
      await change()
      const reused = [await visit(), await visit()]
      // A client without gzip always gets a page drawn for it.
      const fresh = (await visit({ 'accept-encoding': 'identity' })).html
      expect(reused.map(({ html }) => html === fresh)).toEqual([true, true])
      expect(pages.has(fresh), name).toBe(false)
      pages.add(fresh)
    }
  })

  it('moves the time left along', async () => {
    vi.useFakeTimers({
      now: new Date('2026-10-01T00:00:00Z'),
      toFake: ['Date'],
    })
    try {
      const expiresAt = '2026-10-03T00:00:00Z'
      mocks.file = { ...image, uploadOptions: { expiresAt } }
      expect((await visit()).html).toContain('Expires in 2 days')
      vi.setSystemTime(new Date('2026-10-02T12:00:00Z'))
      expect((await visit()).html).toContain('Expires in 12 hours')
    } finally {
      vi.useRealTimers()
    }
  })

  it('refuses the next visitor of a page that was open a moment ago', async () => {
    expect((await visit()).status).toBe(200)
    mocks.file = { ...image, visibility: 'PRIVATE' }
    expect((await visit()).status).toBe(404)
    mocks.file = { ...image, password: hashSync('secret-1', 4) }
    expect((await visit()).html).not.toContain('Lisbon rooftops')
  })

  it('refuses a cached public page at the exact expiry without counting a view', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      const expiresAt = '2026-10-12T10:00:00+02:00'
      mocks.file = { ...image, uploadOptions: { expiresAt } }
      vi.setSystemTime(new Date('2026-10-12T07:59:59.999Z'))
      expect((await visit()).html).toContain(image.name)
      expect((await visit()).html).toContain(image.name)
      expect(drawn).toHaveBeenCalledOnce()

      vi.setSystemTime(new Date('2026-10-12T08:00:00.000Z'))
      const expired = await visit()
      expect(expired.status).toBe(404)
      expect(expired.html).not.toContain(image.name)
      expect(mocks.countView.mock.calls).toEqual([[image.id], [image.id]])
    } finally {
      vi.useRealTimers()
    }
  })

  it('rechecks a deleted page and counts its replacement at the same address separately', async () => {
    expect((await visit()).html).toContain(image.name)
    mocks.file = null
    const gone = await visit()
    expect(gone.status).toBe(404)
    expect(gone.html).not.toContain(image.name)
    mocks.file = { ...image, id: 'replacement', name: 'New roof.png' }
    const replacement = await visit()
    expect(replacement.status).toBe(200)
    expect(replacement.html).toContain('New roof.png')
    expect(replacement.html).not.toContain(image.name)
    expect(mocks.countView.mock.calls).toEqual([[image.id], ['replacement']])
  })

  it('does not replace a new page with an older compression that finishes late', async () => {
    const previous = mocks.config as FlareConfig
    const key = 'late'
    expect(reusedPage(previous, key)).toBeNull()
    const { promise, resolve } = Promise.withResolvers<ArrayBuffer>()
    const old = new Response(null, { headers: { 'content-encoding': 'gzip' } })
    vi.spyOn(old, 'arrayBuffer').mockReturnValue(promise)
    const finishing = keepPage(previous, key, old)
    await saveSharing({ showFilename: false })
    const current = mocks.config as FlareConfig
    expect(reusedPage(current, key)).toBeNull()
    const fresh = new Response('new', {
      headers: { 'content-encoding': 'gzip' },
    })
    await keepPage(current, key, fresh)
    resolve(new TextEncoder().encode('old').buffer)
    expect(await (await finishing).text()).toBe('old')
    expect(await reusedPage(current, key)?.text()).toBe('new')
  })

  it('shows the way back to a shared folder only to who came from it', async () => {
    mocks.file = { ...image, folderId: 'folder-1' }
    const referer = `http://share.example/s/folders/${folderToken}`
    expect((await visit({ referer })).html).toContain('Back to Holiday')
    expect((await visit()).html).not.toContain(folderToken)
    expect((await visit({ referer })).html).toContain('Back to Holiday')
  })

  it('never keeps a private page or one a password opened', async () => {
    mocks.session = { user: { id: image.userId, permissions: ['files.read'] } }
    mocks.file = { ...image, visibility: 'PRIVATE' }
    await visit()
    await visit()
    expect(drawn).toHaveBeenCalledTimes(2)

    mocks.session = null
    mocks.file = { ...image, password: hashSync('secret-1', 4) }
    await visit({}, '?password=secret-1')
    await visit({}, '?password=secret-1')
    expect(drawn).toHaveBeenCalledTimes(4)
    // The password is part of this page's links.
    mocks.file = image
    expect((await visit({}, '?password=other-2')).html).toContain('other-2')
    expect((await visit()).html).not.toContain('other-2')
  })

  it('drops the page unused for longest once 4 MB are kept', async () => {
    const config = mocks.config as FlareConfig
    const keep = (key: string) =>
      keepPage(
        config,
        key,
        new Response(new Uint8Array(1.2 * 1024 ** 2), {
          headers: { 'Content-Encoding': 'gzip' },
        })
      )
    // A lookup starts a store for these settings.
    expect(reusedPage(config, 'a')).toBeNull()
    for (const key of ['a', 'b', 'c']) await keep(key)
    expect(reusedPage(config, 'a')).not.toBeNull()
    await keep('d')
    expect(
      ['a', 'b', 'c', 'd'].filter((key) => reusedPage(config, key))
    ).toEqual(['a', 'c', 'd'])
  })
})
