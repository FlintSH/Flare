import {
  type ShareIslandProps,
  renderFileSharePage,
} from '@/server/html/share-file'
import { hashSync } from 'bcryptjs'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { auditSettled, configureAuditWriter } from '@/lib/audit'
import { FILE_PASSWORD_ATTEMPTS } from '@/lib/files/password-attempts'
import { DOCUMENT_CACHE_CONTROL } from '@/lib/http/document'

const mocks = vi.hoisted(() => ({
  file: undefined as unknown,
  session: null as unknown,
  sharing: {} as Record<string, unknown>,
  count: vi.fn(),
  /** What the page asked for or saved, in order. */
  steps: [] as string[],
}))

const password = 'share-page-password-1'
const passwordHash = hashSync(password, 4)
const image = {
  id: 'share-page-image',
  name: 'Lisbon rooftops.png',
  urlPath: '/owner/lisbon-rooftops.png',
  visibility: 'PUBLIC',
  password: null as string | null,
  userId: 'owner-account-id',
  mimeType: 'image/png',
  // Megabytes, as stored.
  size: 1.5,
  views: 0,
  uploadedAt: new Date('2026-10-01T00:00:00Z'),
  path: 'uploads/owner/storage-key/lisbon-rooftops.png',
  uploadOptions: null as null | Record<string, unknown>,
  folderId: null as string | null,
  user: {
    name: 'Alex Rivera',
    image: '/api/avatars/private.jpg',
    preferences: {},
  },
}
// Wrong passwords are counted per file in this process, so each test that
// enters one uses its own id.
const locked = (id: string) => ({ ...image, id, password: passwordHash })
const named = (name: string, mimeType: string) => ({
  ...image,
  name,
  urlPath: `/owner/${name.replaceAll(' ', '-')}`,
  mimeType,
})
const binary = named('firmware.bin', 'application/octet-stream')
const budget = {
  ...named('Quarterly budget.csv', 'application/vnd.ms-excel'),
  urlPath: '/owner/q3.csv',
}
const owner = {
  user: {
    id: image.userId,
    name: 'Alex Rivera',
    permissions: ['files.read'],
  },
}

vi.mock('@/lib/auth', () => ({
  getAccessSession: async () => {
    mocks.steps.push('session')
    return mocks.session
  },
}))
vi.mock('@/lib/database/counts', () => ({ countFile: mocks.count }))
vi.mock('@/lib/database/prisma', () => ({
  prisma: {
    file: {
      findUnique: async () => {
        mocks.steps.push('file')
        return mocks.file
      },
    },
    user: {
      findUnique: async () => {
        mocks.steps.push('owner')
        return null
      },
    },
  },
}))
vi.mock('@/lib/config', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/config')>()
  const read = async () => {
    const config = structuredClone(actual.DEFAULT_CONFIG)
    Object.assign(
      config.settings.customization.published.sharing,
      mocks.sharing
    )
    return config
  }
  return { ...actual, getConfig: read, getConfigOrDefaults: read }
})

async function open(file: typeof image | null, ...passwords: string[]) {
  mocks.file = file
  const filename = (file ?? image).urlPath.split('/').pop()!
  const query = new URLSearchParams(passwords.map((word) => ['password', word]))
  const response = await renderFileSharePage(
    new Request(
      `http://share.example/owner/${encodeURIComponent(filename)}?${query}`,
      { headers: { 'x-real-ip': '203.0.113.93' } }
    ),
    { userUrlId: 'owner', filename }
  )
  const html = await response.text()
  return { response, html, island: readIsland(html) }
}

/** The props the page hands its browser island, or null without an island. */
function readIsland(html: string): ShareIslandProps | null {
  const props = /id="flare-share-island"[^>]*data-props="([^"]+)"/.exec(html)
  if (!props) return null
  return JSON.parse(
    props[1]
      .replaceAll('&quot;', '"')
      .replaceAll('&#39;', "'")
      .replaceAll('&lt;', '<')
      .replaceAll('&gt;', '>')
      .replaceAll('&amp;', '&')
  )
}

/** The page's one heading, which holds text alone. */
const heading = (html: string) => /<h1[^>]*>([^<]*)<\/h1>/.exec(html)?.[1]
const hasImagePreview = (html: string) =>
  html.includes('<img src="/api/files/owner/lisbon-rooftops.png')

beforeEach(() => {
  configureAuditWriter(async () => undefined)
  mocks.session = null
  mocks.sharing = {}
  mocks.count.mockReset()
})

describe('who can open a share page', () => {
  it('keeps every state out of caches and declares its length', async () => {
    const shown = await open(image)
    const form = await open(locked('share-page-form'))
    for (const { response, html } of [
      shown,
      form,
      await open({ ...image, visibility: 'PRIVATE' }),
      await open(null),
    ]) {
      expect(response.headers.get('cache-control')).toBe(DOCUMENT_CACHE_CONTROL)
      expect(response.headers.get('content-length')).toBe(
        String(Buffer.byteLength(html))
      )
    }
    // The same address sends link-preview crawlers an embed.
    expect(shown.response.headers.get('vary')).toBe('User-Agent')
    expect(form.response.headers.get('vary')).toBe('User-Agent')
  })

  it('varies on the Referer when the back link to a shared folder can show', async () => {
    const { response } = await open({ ...image, folderId: 'folder-1' })
    expect(response.headers.get('vary')).toBe('User-Agent, Referer')
  })

  it.each([
    ['private', { ...image, visibility: 'PRIVATE' }],
    ['missing', null],
  ])('answers not found for a %s file and counts no view', async (_, file) => {
    const { response, html } = await open(file)
    expect(response.status).toBe(404)
    expect(html).toContain('Page not found')
    expect(hasImagePreview(html)).toBe(false)
    expect(mocks.count).not.toHaveBeenCalled()
  })

  it('takes the same steps before it answers for a private file as for a missing one', async () => {
    // Events of the tests before this one are written first.
    await auditSettled()
    configureAuditWriter(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20))
      mocks.steps.push('log')
    })
    const steps = async (file: typeof image | null) => {
      mocks.steps = []
      await open(file)
      return [...mocks.steps]
    }
    const missing = await steps(null)
    expect(await steps({ ...image, visibility: 'PRIVATE' })).toEqual(missing)
    // The refusal is still logged, after the answer.
    await auditSettled()
    expect(mocks.steps).toEqual([...missing, 'log'])
  })

  it.each([
    ['private', { ...image, visibility: 'PRIVATE' }],
    ['protected', locked('share-page-owner')],
  ])('shows a %s file directly to its owner', async (_, file) => {
    mocks.session = owner
    const { response, html } = await open(file)
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe(DOCUMENT_CACHE_CONTROL)
    expect(hasImagePreview(html)).toBe(true)
    expect(html).not.toContain('Password-protected file')
  })

  it.each([
    [true, 'Lisbon rooftops.png'],
    [false, 'Shared file'],
  ])(
    'titles a private file for its owner (filenames shown: %s)',
    async (showFilename, title) => {
      mocks.session = owner
      mocks.sharing = { showFilename }
      const { html } = await open({ ...image, visibility: 'PRIVATE' })
      expect(html).toContain(`<title>${title}</title>`)
    }
  )

  it('asks for the password, then shows the file and counts one view', async () => {
    const file = locked('share-page-password')
    const prompt = await open(file)
    expect(prompt.response.status).toBe(200)
    expect(prompt.html).toContain('Password-protected file')
    expect(hasImagePreview(prompt.html)).toBe(false)

    const wrong = await open(file, 'not-the-password')
    expect(wrong.html).toContain('That password didn’t match.')
    expect(hasImagePreview(wrong.html)).toBe(false)
    expect(mocks.count).not.toHaveBeenCalled()

    const unlocked = await open(file, password)
    expect(unlocked.response.status).toBe(200)
    expect(unlocked.response.headers.get('cache-control')).toBe(
      DOCUMENT_CACHE_CONTROL
    )
    expect(hasImagePreview(unlocked.html)).toBe(true)
    expect(unlocked.html).not.toContain('Password-protected file')
    expect(unlocked.html).not.toContain('That password didn’t match.')
    expect(mocks.count).toHaveBeenCalledExactlyOnceWith(file.id, 'views')
  })

  it('counts no view for a HEAD request, which shows nobody the file', async () => {
    mocks.file = image
    const response = await renderFileSharePage(
      new Request(`http://share.example${image.urlPath}`, { method: 'HEAD' }),
      { userUrlId: 'owner', filename: 'lisbon-rooftops.png' }
    )
    expect(response.status).toBe(200)
    expect(mocks.count).not.toHaveBeenCalled()
  })

  it('reads the first of repeated passwords', async () => {
    const file = locked('share-page-repeated')
    const first = await open(file, password, 'not-the-password')
    expect(hasImagePreview(first.html)).toBe(true)
    const second = await open(file, 'not-the-password', password)
    expect(hasImagePreview(second.html)).toBe(false)
  })

  it('shows a wait message instead of another wrong-password prompt', async () => {
    const file = locked('share-page-paused')
    for (let guess = 1; guess <= FILE_PASSWORD_ATTEMPTS.perRequester; guess++) {
      const { response, html } = await open(file, `wrong-${guess}`)
      expect(response.status).toBe(200)
      expect(html).toContain('That password didn’t match.')
    }

    const { response, html } = await open(file, password)
    expect(response.status).toBe(200)
    expect(html).toContain('Password-protected file')
    expect(html).toContain(
      'Too many incorrect passwords were entered for this file. Wait 15 min, then try again.'
    )
    expect(html).not.toContain('That password didn’t match.')
    expect(html).not.toContain(passwordHash)
    expect(html).not.toContain('<script type="module"')
  })
})

describe('share page layout', () => {
  it('heads a file with its name, type and size, and its actions', async () => {
    const { response, html, island } = await open(image)
    expect(response.status).toBe(200)
    expect(heading(html)).toBe('Lisbon rooftops.png')
    expect(html).toContain('PNG image')
    expect(html).toContain('1.5 MB')
    expect(html).toContain('Uploaded by')
    expect(html).toContain('Alex Rivera')
    // The header comes before the preview, so the actions are in reach
    // however tall the file is.
    expect(hasImagePreview(html)).toBe(true)
    expect(html.indexOf('aria-label="File actions"')).toBeLessThan(
      html.indexOf('<img src="/api/files/owner/lisbon-rooftops.png"')
    )
    for (const action of [
      'Download',
      'Copy link',
      'Extract text',
      'Open original',
    ])
      expect(html).toContain(action)
    expect(html).not.toContain('Copy text')
    // Native Download & Open original work with zero external JS.
    expect(html).toContain(
      'href="/api/files/share-page-image/download" download="Lisbon rooftops.png"'
    )
    expect(html).toContain(
      'href="/owner/lisbon-rooftops.png/raw" target="_blank" rel="noopener noreferrer"'
    )
    expect(island).toBeNull()
    expect(html).not.toContain('<script type="module"')
  })

  it('titles a file by its type when filenames are hidden', async () => {
    mocks.sharing = { showFilename: false }
    const { html } = await open(image)
    expect(heading(html)).toBe('PNG image')
    expect(html).toContain('1.5 MB')
    expect(html).not.toContain('Lisbon')
    expect(html).toContain('alt="Shared file"')
    expect(html).toContain('download="Shared file"')
    // The stored name is part of the file's address, as it is of the page's
    // own, and shows nowhere else.
    expect(html.replaceAll('/owner/lisbon-rooftops.png', '')).not.toContain(
      'lisbon'
    )
  })

  it('shows a whole character for an uploader without a picture', async () => {
    const initial = async (name: string) => {
      const user = { ...image.user, name, image: '' }
      const { html } = await open({ ...image, user })
      return /rounded-full bg-muted text-xs">([^<]*)<\/span>/.exec(html)?.[1]
    }
    expect(await initial('😀 Alex')).toBe('😀')
    expect(await initial('Alex Rivera')).toBe('A')
    expect(await initial('<b>')).toBe('&lt;')
  })

  it('leaves out the details an instance hides', async () => {
    mocks.sharing = {
      showFilename: false,
      showSize: false,
      showUploader: false,
    }
    const { html } = await open(image)
    expect(heading(html)).toBe('PNG image')
    expect(html).not.toContain('1.5 MB')
    expect(html).not.toContain('Uploaded by')
    expect(html).not.toContain('Alex Rivera')
  })

  it('says when a file expires, until it has or the instance hides it', async () => {
    const expiresAt = new Date(Date.now() + 5 * 3600_000 + 60_000).toISOString()
    const expiring = { ...image, uploadOptions: { expiresAt } }
    const { html } = await open(expiring)
    expect(html).toContain('Expires in 5 hours')
    expect(html).toContain(`datetime="${expiresAt}"`)

    const past = { expiresAt: '2020-01-01T00:00:00.000Z' }
    expect((await open({ ...image, uploadOptions: past })).html).not.toContain(
      'Expires'
    )
    expect((await open(image)).html).not.toContain('Expires')

    mocks.sharing = { showExpiry: false }
    const hidden = await open(expiring)
    expect(hidden.html).not.toContain('Expires')
    expect(hidden.html).toContain('PNG image')
  })

  it('keeps each style’s own framing', async () => {
    const framed = await open(image)
    expect(framed.html).toContain('data-share-style="framed"')
    expect(framed.html).not.toContain('A file for you')

    mocks.sharing = { defaultStyle: 'delivery' }
    const delivery = await open(image)
    expect(delivery.html).toContain('data-share-style="delivery"')
    expect(delivery.html).toContain('A file for you')
    expect(delivery.html).toContain('Alex Rivera')

    // A file's own style, chosen by its upload profile, wins.
    const minimal = await open({
      ...image,
      uploadOptions: { shareStyle: 'minimal' },
    })
    expect(minimal.html).toContain('data-share-style="minimal"')
    expect(minimal.html).not.toContain('A file for you')
  })
})

describe('share page file kinds', () => {
  it('gives a file without a preview a small card with named actions', async () => {
    const { html } = await open(binary)
    expect(heading(html)).toBe('firmware.bin')
    expect(html).toContain('BIN file')
    expect(html).toContain('This file type can’t be previewed here.')
    // Stacked under the name, where every action keeps its label.
    expect(html).not.toContain('sr-only lg:not-sr-only')
    expect(html).toContain('aria-label="File actions"')
    expect(html).not.toContain('<script type="module"')
  })

  it('shows an audio player from the start, so loading never resizes it', async () => {
    const { html } = await open(named('Chime.mp3', 'audio/mpeg'))
    expect(html).toContain('MP3 audio')
    expect(html).toContain('<audio')
    expect(html).toContain('aria-label="Chime.mp3 audio player"')
    expect(html).not.toContain('Loading')
    expect(html).not.toContain('<script type="module"')
  })

  it('names an archive Flare can’t browse by its real name and still offers it', async () => {
    mocks.sharing = { showFilename: false }
    const { html, island } = await open(
      named('footage.rar', 'application/octet-stream')
    )
    expect(html).toContain('RAR archive')
    expect(html).toContain('this one to open it on your device')
    expect(html).toContain('download="Shared file"')
    expect(island).toBeNull()
    expect(html).not.toContain('<script type="module"')
  })

  it('opens text stored under a generic type, with its text to copy', async () => {
    const { html, island } = await open(
      named('README.md', 'application/octet-stream')
    )
    expect(html).toContain('Markdown')
    expect(html).toContain('Copy text')
    expect(island).not.toBeNull()
    expect(html).not.toContain('can’t be previewed')
  })

  it.each([
    [true, 'csv_to_json.py', 'csv_to_json.py'],
    [false, 'Shared file', 'Python'],
  ])(
    'names the language from the real filename (shown: %s)',
    async (showFilename, name, title) => {
      mocks.sharing = { showFilename }
      const { html, island } = await open(named('csv_to_json.py', 'text/plain'))
      expect(island?.file).toMatchObject({
        name,
        kind: 'text',
        language: 'python',
      })
      expect(heading(html)).toBe(title)
      expect(html).toContain(`download="${name}"`)
    }
  )

  it('sends the archive format the browser reads', async () => {
    mocks.sharing = { showFilename: false }
    const { island } = await open(named('site.tgz', 'application/octet-stream'))
    expect(island?.file).toMatchObject({
      kind: 'archive',
      archiveFormat: 'tar.gz',
    })
  })

  it('tells the viewer a tab-separated file’s delimiter', async () => {
    const { island } = await open(named('cities.tsv', 'text/csv'))
    expect(island?.file).toMatchObject({ kind: 'csv', delimiter: '\t' })
  })
})

/**
 * What the share page hands its browser island is serialized into the page for
 * every visitor, whatever the markup shows.
 */
describe('what the share page sends to the browser', () => {
  it('sends the viewer fields and nothing else about the file', async () => {
    const stored = {
      ...budget,
      password: passwordHash,
      uploadOptions: { expiresAt: null, profileId: 'private-profile-id' },
      folderId: 'private-folder-id',
    }
    const { html, island } = await open(stored, password)
    expect(island).toEqual({
      file: {
        id: stored.id,
        name: stored.name,
        urlPath: stored.urlPath,
        visibility: 'PUBLIC',
        mimeType: stored.mimeType,
        size: 1572864,
        kind: 'csv',
      },
      verifiedPassword: password,
    })
    // Never the stored password hash, the owner, the storage key, the
    // folder or the upload profile, in the island or anywhere in the page.
    for (const secret of [
      passwordHash,
      stored.userId,
      'storage-key',
      stored.folderId,
      'private-profile-id',
    ])
      expect(html, secret).not.toContain(secret)
    for (const secret of ['Alex Rivera', 'private.jpg'])
      expect(JSON.stringify(island), secret).not.toContain(secret)
  })

  it.each([
    ['a file that has none', budget, null],
    ['its owner', { ...budget, password: passwordHash }, owner],
  ])(
    'leaves out a password nobody checked: for %s',
    async (_case, file, session) => {
      mocks.session = session
      const { html, island } = await open(file, 'typed for another file')
      expect(island?.file.name).toBe(budget.name)
      expect(island).not.toHaveProperty('verifiedPassword')
      expect(html).not.toMatch(/typed.for.another.file/)
    }
  )

  it('sends a stand-in for a hidden filename', async () => {
    mocks.sharing = { showFilename: false }
    const { html, island } = await open(budget)
    expect(island?.file).toMatchObject({ name: 'Shared file', kind: 'csv' })
    expect(html).not.toContain('Quarterly')
  })

  it('leaves out the size when sizes are hidden', async () => {
    mocks.sharing = { showSize: false }
    const { island } = await open(budget)
    expect(island?.file.name).toBe(budget.name)
    expect(island?.file).not.toHaveProperty('size')
  })
})
