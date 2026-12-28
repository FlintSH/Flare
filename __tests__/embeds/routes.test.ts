import { GET as embed } from '@/app/(raw)/[userUrlId]/[filename]/embed/route'
import { GET as media } from '@/app/(raw)/[userUrlId]/[filename]/media/route'
import { GET as oembed } from '@/app/api/oembed/route'
import {
  GET as readEmbed,
  PATCH as saveEmbed,
} from '@/app/api/profile/embed/route'
import { createApp } from '@/server/app'
import { hashSync } from 'bcryptjs'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { auditSettled, configureAuditWriter } from '@/lib/audit'
import { DEFAULT_APPEARANCE } from '@/lib/customization/schema'
import { DEFAULT_PERSONAL_EMBED } from '@/lib/embeds/defaults'

const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  findFile: vi.fn(),
  findUser: vi.fn(),
  updateUser: vi.fn(),
  publicUrl: vi.fn(),
  storageKind: 'local' as 'local' | 's3',
  sharing: {} as Record<string, unknown>,
  ownerPermissions: ['files.share'] as string[],
  audit: vi.fn(),
  poster: vi.fn(),
}))

vi.mock('@/lib/auth', () => ({ getAccessSession: mocks.session }))
vi.mock('@/lib/database/prisma', () => {
  const user = {
    findUnique: mocks.findUser,
    findUniqueOrThrow: mocks.findUser,
    update: mocks.updateUser,
  }
  return {
    prisma: {
      file: { findUnique: mocks.findFile },
      user,
      $transaction: (run: (tx: unknown) => unknown) =>
        run({ user, $queryRaw: async () => [] }),
    },
  }
})
vi.mock('@/lib/permissions/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/permissions/server')>()),
  getUserAccess: async () => ({
    roles: [],
    permissions: mocks.ownerPermissions,
  }),
}))
vi.mock('@/lib/storage', () => ({
  getStorageProvider: async () => ({
    kind: mocks.storageKind,
    getPublicUrl: mocks.publicUrl,
  }),
}))
vi.mock('@/lib/files/video-poster', () => ({
  videoPosterWithin: mocks.poster,
}))
vi.mock('@/lib/config', () => ({
  getConfig: async () => ({
    settings: {
      customization: {
        published: {
          ...DEFAULT_APPEARANCE,
          sharing: { ...DEFAULT_APPEARANCE.sharing, ...mocks.sharing },
        },
      },
    },
  }),
}))

const DISCORD =
  'Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)'
const app = createApp()
const password = 'disposable-file-password'

const image = {
  id: 'embed-file',
  name: 'photo.png',
  urlPath: '/owner/photo.png',
  path: 'owner/key/photo.png',
  mimeType: 'image/png',
  size: 2,
  visibility: 'PUBLIC' as 'PUBLIC' | 'PRIVATE',
  password: null as string | null,
  userId: 'owner-id',
  views: 3,
  uploadedAt: new Date('2026-11-12T10:00:00Z'),
  user: { name: 'Mira', preferences: {} },
}
const video = {
  ...image,
  name: 'clip.mp4',
  urlPath: '/owner/clip.mp4',
  path: 'owner/key/clip.mp4',
  mimeType: 'video/mp4',
}

const params = (filename: string) => ({
  params: Promise.resolve({ userUrlId: 'owner', filename }),
})

function request(path: string, agent?: string) {
  return new Request(`https://flare.example${path}`, {
    headers: {
      host: 'flare.example',
      ...(agent ? { 'user-agent': agent } : {}),
    },
  })
}

const embedOf = (name: string, agent?: string, query = '') =>
  embed(request(`/owner/${name}/embed${query}`, agent), params(name))
const mediaOf = (name: string, agent?: string, query = '') =>
  media(request(`/owner/${name}/media${query}`, agent), params(name))

beforeEach(() => {
  vi.resetAllMocks()
  vi.stubEnv('NEXTAUTH_URL', 'https://flare.example')
  configureAuditWriter(mocks.audit)
  mocks.session.mockResolvedValue(null)
  mocks.findFile.mockResolvedValue(image)
  mocks.findUser.mockResolvedValue(null)
  mocks.publicUrl.mockResolvedValue(null)
  mocks.storageKind = 'local'
  mocks.sharing = {}
  mocks.ownerPermissions = ['files.share']
})

describe('what a link-preview fetcher is sent', () => {
  it.each([
    [DISCORD, true],
    ['Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)', true],
    ['TelegramBot (like TwitterBot)', true],
    ['WhatsApp/2.23.20.0 A', false],
    ['Twitterbot/1.0', false],
  ] as const)(
    'previews public shares for %s without forwarding unused passwords',
    async (agent, bare) => {
      const fetchShare = (name: string) =>
        app.request(request(`/owner/${name}?password=unused`, agent))
      const photo = await fetchShare('photo.png')
      if (bare) {
        expect(photo.status).toBe(307)
        expect(photo.headers.get('location')).toBe('/owner/photo.png/raw')
      } else {
        const html = await photo.text()
        expect(html).toContain(
          '<meta name="twitter:image" content="https://flare.example/owner/photo.png/raw">'
        )
        expect(html).not.toContain('unused')
      }

      mocks.findFile.mockResolvedValue(video)
      mocks.poster.mockResolvedValue({ width: 405, height: 720 })
      const clip = await (await fetchShare('clip.mp4')).text()
      expect(clip).toContain('<meta property="og:video:width" content="405">')
      expect(clip).toContain('<meta property="og:video:height" content="720">')
      expect(clip).not.toContain('unused')

      mocks.findFile.mockResolvedValue({
        ...image,
        name: 'voice.ogg',
        urlPath: '/owner/voice.ogg',
        mimeType: 'audio/ogg',
      })
      const audio = await (await fetchShare('voice.ogg')).text()
      expect(audio).toContain(
        '<meta property="og:audio" content="https://flare.example/owner/voice.ogg/raw">'
      )
      expect(audio).not.toContain('unused')

      mocks.findFile.mockResolvedValue({
        ...image,
        name: 'notes <a> & "b".txt',
        urlPath: '/owner/notes.txt',
        mimeType: 'text/plain',
      })
      const paste = await (await fetchShare('notes.txt')).text()
      expect(paste).toContain(
        '<meta property="og:title" content="notes &lt;a&gt; &amp; &quot;b&quot;.txt (2 MB)">'
      )
      expect(paste).not.toMatch(/unused|og:(image|video|audio)/)
    }
  )

  it('does not disclose the stored address for a locked file found under a different spelling', async () => {
    mocks.findFile.mockResolvedValueOnce(null).mockResolvedValue({
      ...video,
      name: 'private-clip.mp4',
      urlPath: '/owner/private-clip.mp4',
      password: hashSync(password, 4),
    })
    const response = await app.request(
      request('/owner/private%20clip.mp4', DISCORD)
    )
    expect(response.status).toBe(200)
    const html = await response.text()
    expect(html).toContain('Protected file - Flare')
    expect(html).not.toMatch(
      /private-clip|Mira|og:(image|video)|thumbnail|oembed/i
    )
    expect(mocks.poster).not.toHaveBeenCalled()
  })

  it.each([
    { id: video.userId, permissions: ['files.read'] },
    { id: 'moderator', permissions: ['content.read'] },
  ])(
    'never uses the session of $id to unlock a public preview',
    async (user) => {
      mocks.session.mockResolvedValue({ user })
      const preview = (query = '') =>
        app.request(request(`/owner/clip.mp4${query}`, 'Twitterbot/1.0'))
      mocks.findFile.mockResolvedValue({
        ...video,
        password: hashSync(password, 4),
      })
      const locked = await (await preview()).text()
      expect(locked).toContain('Protected file - Flare')
      expect(locked).not.toMatch(/clip\.mp4|thumbnail|Mira|og:(video|image)/)
      expect(mocks.poster).not.toHaveBeenCalled()
      // An explicit password still has to be verified, even in this session.
      const unlocked = await preview(`?password=${password}`)
      expect(await unlocked.text()).toContain('property="og:video"')
    }
  )

  it.each([
    { visibility: 'PRIVATE' },
    { uploadOptions: { expiresAt: '2000-01-01T00:00:00Z' } },
  ])(
    'hides restricted videos from the owner on /embed and crawler requests (%j)',
    async (restriction) => {
      mocks.session.mockResolvedValue({
        user: { id: video.userId, permissions: ['files.read'] },
      })
      mocks.findFile.mockResolvedValue({ ...video, ...restriction })
      for (const response of [
        await embedOf('clip.mp4'),
        await app.request(request('/owner/clip.mp4', DISCORD)),
      ]) {
        expect(response.status).toBe(404)
        expect(await response.text()).toBe('')
      }
      expect(mocks.poster).not.toHaveBeenCalled()
    }
  )

  it('withholds a video that expired while its frame was being prepared', async () => {
    const now = Date.now()
    const time = vi.spyOn(Date, 'now').mockReturnValue(now)
    mocks.findFile.mockResolvedValue({
      ...video,
      uploadOptions: { expiresAt: new Date(now + 1000).toISOString() },
    })
    mocks.poster.mockImplementationOnce(async () => {
      time.mockReturnValue(now + 1000)
      return { width: 405, height: 720 }
    })
    const response = await embedOf('clip.mp4', DISCORD)
    expect(mocks.poster).toHaveBeenCalledOnce()
    expect(response.status).toBe(404)
    expect(await response.text()).toBe('')
  })

  it('redirects an app that shows images on their own to the image', async () => {
    const response = await embedOf('photo.png', DISCORD)
    expect(response.status).toBe(307)
    expect(response.headers.get('location')).toBe('/owner/photo.png/raw')
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(response.headers.get('vary')).toBe('User-Agent')
  })

  it('sends other apps, and anyone opening it, the card as a small page', async () => {
    const response = await embedOf('photo.png', 'Twitterbot/1.0')
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe(
      'text/html; charset=utf-8'
    )
    // Nothing in the page may load or run.
    expect(response.headers.get('content-security-policy')).toBe(
      "default-src 'none'; sandbox"
    )
    const html = await response.text()
    expect(html).toContain('<title>photo.png (2 MB)</title>')
    expect(html).toContain(
      '<meta property="og:image" content="https://flare.example/owner/photo.png/raw">'
    )
    expect(html.length).toBeLessThan(2000)
  })

  it('sends the card for every file once the instance chooses rich embeds', async () => {
    mocks.sharing = { embedMode: 'rich', embedColor: '#5b8def' }
    const response = await embedOf('photo.png', DISCORD)
    expect(response.status).toBe(200)
    expect(await response.text()).toContain(
      '<meta name="theme-color" content="#5b8def">'
    )
  })

  it("uses the owner's own embed only while their roles allow one", async () => {
    mocks.findFile.mockResolvedValue({
      ...image,
      user: {
        name: 'Mira',
        preferences: {
          embed: { mode: 'rich', design: 'custom', siteName: 'mira.example' },
        },
      },
    })
    const own = await embedOf('photo.png', DISCORD)
    expect(await own.text()).toContain(
      '<meta property="og:site_name" content="mira.example">'
    )
    mocks.ownerPermissions = ['files.read']
    const revoked = await embedOf('photo.png', DISCORD)
    expect(revoked.status).toBe(307)
  })

  it('never puts a signed storage URL in a video preview', async () => {
    mocks.findFile.mockResolvedValue(video)
    mocks.storageKind = 's3'
    mocks.publicUrl.mockResolvedValue(
      'https://bucket.example/clip.mp4?X-Amz-Expires=21600'
    )
    const response = await embedOf('clip.mp4', DISCORD)
    const html = await response.text()
    expect(html).toContain(
      '<meta property="og:video" content="https://flare.example/owner/clip.mp4/media">'
    )
    expect(html).not.toContain('X-Amz')
    expect(mocks.publicUrl).not.toHaveBeenCalled()
  })

  it('previews a video with a frame from it, in its own shape', async () => {
    mocks.findFile.mockResolvedValue(video)
    mocks.poster.mockResolvedValue({
      image: Buffer.alloc(1),
      width: 405,
      height: 720,
    })
    const html = await (await embedOf('clip.mp4', DISCORD)).text()
    expect(mocks.poster).toHaveBeenCalledWith(
      expect.objectContaining({ id: video.id, path: video.path }),
      expect.any(Number)
    )
    expect(html).toContain(
      '<meta property="og:image" content="https://flare.example/api/files/embed-file/thumbnail?w=1280">'
    )
    expect(html).toContain('<meta property="og:video:width" content="405">')
    expect(html).toContain('<meta property="og:video:height" content="720">')
  })

  it('never reads a frame of a video the fetcher may not open', async () => {
    mocks.findFile.mockResolvedValue({ ...video, visibility: 'PRIVATE' })
    const response = await embedOf('clip.mp4', DISCORD)
    expect(response.status).toBe(404)
    expect(mocks.poster).not.toHaveBeenCalled()
  })

  it('answers a missing or private file with nothing', async () => {
    mocks.findFile.mockResolvedValue({ ...image, visibility: 'PRIVATE' })
    const hidden = await embedOf('photo.png', DISCORD)
    expect(hidden.status).toBe(404)
    expect(await hidden.text()).toBe('')
    mocks.findFile.mockResolvedValue(null)
    const missing = await embedOf('nothing.png', DISCORD)
    expect(missing.status).toBe(404)
  })

  it('says a file behind a password is protected, and previews it with the password', async () => {
    mocks.findFile.mockResolvedValue({
      ...image,
      password: hashSync(password, 4),
    })
    const locked = await embedOf('photo.png', DISCORD)
    expect(locked.status).toBe(200)
    const html = await locked.text()
    expect(html).toContain('<title>Protected file - Flare</title>')
    expect(html).not.toMatch(/photo\.png\/raw|Mira|2\.00 MB/)

    const query = new URLSearchParams({ password })
    const unlocked = await embedOf('photo.png', DISCORD, `?${query}`)
    expect(unlocked.status).toBe(307)
    expect(unlocked.headers.get('location')).toBe(
      `/owner/photo.png/raw?${query}`
    )
  })

  it('records the request against the file', async () => {
    await embedOf('photo.png', DISCORD)
    await auditSettled()
    expect(mocks.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'file.embed',
        targetId: 'embed-file',
        route: '/[userUrlId]/[filename]/embed',
      })
    )
  })
})

describe('the media address', () => {
  it('signs a new storage URL for a video on every request', async () => {
    mocks.findFile.mockResolvedValue(video)
    mocks.publicUrl
      .mockResolvedValueOnce('https://bucket.example/clip.mp4?sig=1')
      .mockResolvedValueOnce('https://bucket.example/clip.mp4?sig=2')
    for (const signature of ['1', '2']) {
      const response = await mediaOf('clip.mp4')
      expect(response.status).toBe(302)
      expect(response.headers.get('location')).toBe(
        `https://bucket.example/clip.mp4?sig=${signature}`
      )
      expect(response.headers.get('cache-control')).toBe('private, no-store')
    }
    // Signed under the type Flare recorded for the file.
    expect(mocks.publicUrl).toHaveBeenCalledWith(
      'owner/key/clip.mp4',
      'video/mp4'
    )
  })

  it("leads to the file's raw content when storage has no URL of its own", async () => {
    mocks.findFile.mockResolvedValue(video)
    const response = await mediaOf('clip.mp4')
    expect(response.status).toBe(302)
    expect(response.headers.get('location')).toBe('/owner/clip.mp4/raw')
  })

  it('never hands out a storage URL for other kinds of file', async () => {
    mocks.publicUrl.mockResolvedValue('https://bucket.example/photo.png?sig=1')
    const response = await mediaOf('photo.png')
    expect(response.headers.get('location')).toBe('/owner/photo.png/raw')
    expect(mocks.publicUrl).not.toHaveBeenCalled()
  })

  it('checks access before answering, and keeps the password in the address', async () => {
    mocks.publicUrl.mockResolvedValue('https://bucket.example/clip.mp4?sig=1')
    mocks.findFile.mockResolvedValue({ ...video, visibility: 'PRIVATE' })
    const hidden = await mediaOf('clip.mp4')
    expect(hidden.status).toBe(404)
    expect(hidden.headers.get('location')).toBeNull()

    mocks.findFile.mockResolvedValue({
      ...video,
      password: hashSync(password, 4),
    })
    const locked = await mediaOf('clip.mp4')
    expect(locked.status).toBe(401)
    expect(locked.headers.get('location')).toBeNull()
    // No cache may keep a refusal where the redirect belongs.
    expect(locked.headers.get('cache-control')).toBe('private, no-store')

    mocks.publicUrl.mockResolvedValue(null)
    const query = new URLSearchParams({ password })
    const unlocked = await mediaOf('clip.mp4', undefined, `?${query}`)
    expect(unlocked.headers.get('location')).toBe(
      `/owner/clip.mp4/raw?${query}`
    )
  })
})

describe('oEmbed', () => {
  const lookup = (url: string, format = 'json') =>
    oembed(request(`/api/oembed?${new URLSearchParams({ url, format })}`))

  it('resolves a canonical share link under the configured base path', async () => {
    vi.stubEnv('NEXTAUTH_URL', 'https://flare.example/files/')
    const response = await lookup(
      'https://FLARE.example:443/files/owner//photo.png/?v=2#link'
    )
    expect(response.status).toBe(200)
    expect(mocks.findFile).toHaveBeenCalledWith(
      expect.objectContaining({ where: { urlPath: '/owner/photo.png' } })
    )
  })

  it('does not describe local files for other origins or non-share addresses', async () => {
    for (const url of [
      'https://elsewhere.example/owner/photo.png',
      '//elsewhere.example/owner/photo.png',
      'ftp://flare.example/owner/photo.png',
      'https://someone@flare.example/owner/photo.png',
      '/u/shortcode',
      '/dashboard/files',
      '/owner/photo%2Fraw',
    ])
      expect((await lookup(url)).status, url).toBe(404)
    expect(mocks.findFile).not.toHaveBeenCalled()
  })

  it('withholds a file that expired while loading its card', async () => {
    const now = Date.now()
    const time = vi.spyOn(Date, 'now').mockReturnValue(now)
    mocks.findFile.mockResolvedValue({
      ...image,
      uploadOptions: { expiresAt: new Date(now + 1000).toISOString() },
      user: {
        name: 'Mira',
        preferences: { embed: { mode: 'rich' } },
      },
    })
    vi.spyOn(
      await import('@/lib/permissions/server'),
      'getUserAccess'
    ).mockImplementationOnce(async () => {
      time.mockReturnValue(now + 1000)
      return { roles: [], permissions: ['files.share'] }
    })
    const response = await lookup('/owner/photo.png')
    expect(response.status).toBe(404)
    expect(await response.json()).toEqual({ error: 'Not found' })
  })

  it("describes a public file with the card's own lines", async () => {
    mocks.sharing = { authorTemplate: '{{uploader}}' }
    const response = await lookup('https://flare.example/owner/photo.png')
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      version: '1.0',
      type: 'link',
      title: 'photo.png (2 MB)',
      author_name: 'Mira',
      provider_name: 'Flare',
      provider_url: 'https://flare.example',
    })
    expect(mocks.findFile).toHaveBeenCalledWith(
      expect.objectContaining({ where: { urlPath: '/owner/photo.png' } })
    )
  })

  it('answers only for files anyone may open', async () => {
    for (const hidden of [
      { ...image, visibility: 'PRIVATE' as const },
      { ...image, password: hashSync(password, 4) },
      null,
    ]) {
      mocks.findFile.mockResolvedValue(hidden)
      const response = await lookup('https://flare.example/owner/photo.png')
      expect(response.status).toBe(404)
      expect(JSON.stringify(await response.json())).not.toMatch(/photo|Mira/)
    }
  })

  it('refuses addresses that are not share links, and other formats', async () => {
    for (const url of [
      '',
      'not a url at all %',
      'https://flare.example/',
      'https://flare.example/owner',
      'https://flare.example/owner/photo.png/raw',
      'https://flare.example/owner/%E0%A4%A',
      'https://flare.example/owner/photo%00.png',
    ])
      expect((await lookup(url)).status, url).toBe(404)
    expect(
      (await lookup('https://flare.example/owner/photo.png', 'xml')).status
    ).toBe(501)
  })
})

describe('personal embed settings API', () => {
  const account = { id: 'owner-id', permissions: ['files.share'] }
  const save = (body: unknown, origin = 'https://flare.example') =>
    saveEmbed(
      new Request('https://flare.example/api/profile/embed', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Origin: origin },
        body: JSON.stringify(body),
      })
    )

  it('reads the saved choice and whether the instance allows one', async () => {
    mocks.session.mockResolvedValue({ user: account })
    mocks.findUser.mockResolvedValue({
      preferences: { embed: { mode: 'rich' } },
    })
    const response = await readEmbed(request('/api/profile/embed'))
    expect(await response.json()).toEqual({
      data: { ...DEFAULT_PERSONAL_EMBED, mode: 'rich' },
      allowed: true,
    })
  })

  it('saves beside the other preferences an account has', async () => {
    mocks.session.mockResolvedValue({ user: account })
    mocks.findUser.mockResolvedValue({
      preferences: { customization: { themeMode: 'dark' } },
    })
    const response = await save({ mode: 'rich', design: 'custom', title: 'Hi' })
    expect(response.status).toBe(200)
    expect(mocks.updateUser).toHaveBeenCalledWith({
      where: { id: 'owner-id' },
      data: {
        preferences: {
          customization: { themeMode: 'dark' },
          embed: {
            ...DEFAULT_PERSONAL_EMBED,
            mode: 'rich',
            design: 'custom',
            title: 'Hi',
          },
        },
      },
    })
  })

  it('refuses a signed-out visitor, a role that cannot share, and other sites', async () => {
    expect((await save({ mode: 'rich' })).status).toBe(401)
    mocks.session.mockResolvedValue({
      user: { id: 'owner-id', permissions: ['files.read'] },
    })
    expect((await save({ mode: 'rich' })).status).toBe(403)
    mocks.session.mockResolvedValue({ user: account })
    expect(
      (await save({ mode: 'rich' }, 'https://elsewhere.example')).status
    ).toBe(403)
    expect(mocks.updateUser).not.toHaveBeenCalled()
  })

  it('refuses unknown placeholders and a choice the instance turned off', async () => {
    mocks.session.mockResolvedValue({ user: account })
    expect((await save({ title: '{{password}}' })).status).toBe(400)
    mocks.sharing = { personalEmbeds: false }
    const response = await save({ mode: 'rich' })
    expect(response.status).toBe(403)
    expect(await response.json()).toEqual({
      error: 'This instance uses one embed for every account.',
    })
    expect(mocks.updateUser).not.toHaveBeenCalled()
  })
})
