import {
  renderSharedFolderFilePage,
  renderSharedFolderPage,
} from '@/server/html/share-folder'
import { hashSync } from 'bcryptjs'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { FILE_PASSWORD_ATTEMPTS } from '@/lib/files/password-attempts'
import { getSharedFolder } from '@/lib/folders/shared'

const mocks = vi.hoisted(() => ({
  folder: vi.fn(),
  file: vi.fn(),
  files: [] as (Omit<typeof file, 'password'> & { password: string | null })[],
  session: vi.fn(),
}))

vi.mock('@/lib/database/prisma', () => ({
  prisma: {
    vaultFolder: { findUnique: mocks.folder },
    file: { findFirst: mocks.file },
    $queryRaw: async () => [
      {
        ...(await mocks.folder()),
        total: mocks.files.length,
        files: mocks.files.map(({ password, ...file }) => ({
          ...file,
          hasPassword: Boolean(password),
        })),
      },
    ],
  },
}))
vi.mock('@/lib/auth', () => ({ getAccessSession: mocks.session }))
vi.mock('@/lib/config', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/config')>()
  const read = async () => ({
    ...actual.DEFAULT_CONFIG,
    settings: {
      ...actual.DEFAULT_CONFIG.settings,
      customization: {
        ...actual.DEFAULT_CONFIG.settings.customization,
        published: {
          ...actual.DEFAULT_CONFIG.settings.customization.published,
          sharing: {
            ...actual.DEFAULT_CONFIG.settings.customization.published.sharing,
            showFilename: true,
            showSize: true,
            showFooter: false,
          },
        },
      },
      general: {
        ...actual.DEFAULT_CONFIG.settings.general,
        credits: { showFooter: false },
      },
    },
  })
  return { ...actual, getConfig: read, getConfigOrDefaults: read }
})

const token = 'unguessable-folder-share-token'
const fileId = 'opaque-file-id'
const password = 'folder pass &+'
const passwordHash = hashSync(password, 4)
const canonicalPath = '/recipient-slug/Quarterly Budget FY26.pdf'
const opaquePath = `/s/folders/${token}/files/${fileId}`
const file = {
  id: fileId,
  name: 'Quarterly Budget FY26.pdf',
  urlPath: canonicalPath,
  mimeType: 'application/pdf',
  size: 12.345,
  password: passwordHash,
  userId: 'owner-id',
  visibility: 'PUBLIC' as const,
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.session.mockResolvedValue(null)
  mocks.file.mockResolvedValue(file)
  mocks.folder.mockResolvedValue({
    id: 'folder',
    name: 'Marketing assets',
    userId: file.userId,
  })
  mocks.files = [file]
})

function openFolder(shareToken = token, page?: string) {
  const query = page ? `?page=${encodeURIComponent(page)}` : ''
  return renderSharedFolderPage(
    new Request(`http://share.example/s/folders/${shareToken}${query}`, {
      headers: { 'x-real-ip': '198.51.100.20' },
    }),
    { token: shareToken }
  )
}

function openFile(providedPassword?: string | string[], shareToken = token) {
  const query = new URLSearchParams()
  if (Array.isArray(providedPassword)) {
    for (const value of providedPassword) query.append('password', value)
  } else if (providedPassword !== undefined) {
    query.set('password', providedPassword)
  }
  const qs = query.toString()
  return renderSharedFolderFilePage(
    new Request(
      `http://share.example/s/folders/${shareToken}/files/${fileId}${qs ? `?${qs}` : ''}`,
      { headers: { 'x-real-ip': '198.51.100.20' } }
    ),
    { token: shareToken, fileId }
  )
}

function expectNoProtectedMetadata(serialized: string) {
  for (const secret of [
    file.name,
    encodeURIComponent(file.name),
    canonicalPath,
    'recipient-slug',
    'Quarterly',
    file.mimeType,
    String(file.size),
    passwordHash,
    file.userId,
  ])
    expect(serialized).not.toContain(secret)
}

describe('protected shared-folder links', () => {
  it('masks filename-derived paths in both serialized data and the rendered folder page', async () => {
    const data = await getSharedFolder(token)
    expect(data!.files[0]).toMatchObject({
      name: 'Password-protected file',
      href: opaquePath,
      thumbnail: null,
      mimeType: null,
      size: null,
      hasPassword: true,
    })
    expectNoProtectedMetadata(JSON.stringify(data))

    const response = await openFolder()
    expect(response.status).toBe(200)
    const html = await response.text()
    expect(html).toContain('<meta name="robots" content="noindex, nofollow">')
    expect(html).toContain('<meta name="referrer" content="same-origin">')
    expect(html).toContain(`href="${opaquePath}"`)
    expect(html).toContain('Password-protected file')
    expect(html).not.toContain('<script type="module"')
    // Only the brand logo uses <img>; no file tile thumbnails are emitted.
    expect(html).not.toContain('/thumbnail')
    expectNoProtectedMetadata(html)
  })

  it.each([undefined, 'wrong-password'])(
    'keeps the prompt and form action opaque before verification (%s)',
    async (provided) => {
      const response = await openFile(provided)
      expect(response.status).toBe(200)
      expect(response.headers.get('location')).toBeNull()
      const html = await response.text()
      expect(html).toContain('<meta name="robots" content="noindex, nofollow">')
      expect(html).toContain('<meta name="referrer" content="same-origin">')
      expect(html).toContain(`action="${opaquePath}"`)
      expect(html).toContain('Password-protected file')
      if (provided) expect(html).toContain('That password didn’t match.')
      expect(html).toContain('type="password"')
      expect(html).not.toContain('<script type="module"')
      expectNoProtectedMetadata(html)
    }
  )

  it('rechecks the active share token, direct membership, and PUBLIC visibility before checking access', async () => {
    await openFile()
    expect(mocks.file).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: fileId,
          userId: file.userId,
          visibility: 'PUBLIC',
          folder: { shareToken: token },
        },
      })
    )
    mocks.file.mockResolvedValueOnce(null)
    // Even a correct password is insufficient if the file has moved, become
    // private, or the folder's link was disabled or replaced.
    const missing = await openFile(password)
    expect(missing.status).toBe(404)
    expect(missing.headers.get('location')).toBeNull()
  })

  it('reveals an encoded canonical URL only after the real password check succeeds', async () => {
    const response = await openFile(password)
    expect(response.status).toBe(307)
    const location = response.headers.get('location')
    expect(location).not.toBeNull()
    const destination = new URL(location!, 'https://flare.test')
    expect(destination.pathname).toBe(
      '/recipient-slug/Quarterly%20Budget%20FY26.pdf'
    )
    expect(destination.searchParams.get('password')).toBe(password)
  })

  it('tells visitors when password checks for the file are paused', async () => {
    // Attempt limits are process-wide; use a file no other case touches.
    mocks.file.mockResolvedValue({ ...file, id: 'paused-folder-file' })
    for (
      let attempt = 1;
      attempt <= FILE_PASSWORD_ATTEMPTS.perRequester;
      attempt++
    ) {
      const attemptRes = await openFile(`wrong-${attempt}`)
      expect(attemptRes.status).toBe(200)
      expect(await attemptRes.text()).toContain('That password didn’t match.')
    }

    const paused = await openFile(password)
    expect(paused.status).toBe(200)
    expect(paused.headers.get('location')).toBeNull()
    const html = await paused.text()
    expect(html).toContain(
      'Too many incorrect passwords were entered for this file.'
    )
    expect(html).toContain('Wait 15 min, then try again.')
    expect(html).toContain(`action="${opaquePath}"`)
    expectNoProtectedMetadata(html)
  })

  it('lets the existing owner access rule bypass the password', async () => {
    mocks.session.mockResolvedValue({
      user: {
        id: file.userId,
        permissions: ['files.read', 'appearance.personal'],
      },
    })
    const response = await openFile()
    expect(response.status).toBe(307)
    expect(response.headers.get('location')).toBe(
      '/recipient-slug/Quarterly%20Budget%20FY26.pdf'
    )
  })

  it('rejects malformed share tokens and non-scalar password submissions without a lookup', async () => {
    expect((await openFile(password, 'bad-token')).status).toBe(404)
    expect((await openFile([password, password])).status).toBe(404)
    expect(mocks.file).not.toHaveBeenCalled()
  })

  it('preserves canonical links for files deliberately published without a password', async () => {
    mocks.files = [{ ...file, password: null }]
    const data = await getSharedFolder(token)
    expect(data!.files[0]).toMatchObject({
      name: file.name,
      href: '/recipient-slug/Quarterly%20Budget%20FY26.pdf',
      // Only an image or a video has a picture to show on its tile.
      thumbnail: null,
      hasPassword: false,
    })
  })

  // The tile's picture is the file's thumbnail, which can be resized and
  // adds no view; the raw link it used to load is the whole original.
  it('shows an image or a video by its thumbnail', async () => {
    const image = { ...file, password: null, mimeType: 'image/jpeg' }
    const video = { ...image, mimeType: 'video/mp4' }
    mocks.files = [
      image,
      { ...image, mimeType: 'image/gif' },
      video,
      // A protected video's frame would show what it holds.
      { ...video, password: file.password },
      file,
    ]
    const data = await getSharedFolder(token)
    expect(data!.files.map((entry) => entry.thumbnail)).toEqual([
      { url: `/api/files/${fileId}/thumbnail`, video: false },
      { url: `/api/files/${fileId}/thumbnail`, video: false },
      { url: `/api/files/${fileId}/thumbnail`, video: true },
      null,
      null,
    ])
  })

  it('links files from earlier builds the way the library spells them', async () => {
    // Earlier builds could keep the original name in a file's URL.
    const urlPath = '/recipient-slug/Q&A notes #2.png'
    const page = '/recipient-slug/Q&A%20notes%20%232.png'
    mocks.files = [{ ...file, urlPath, mimeType: 'image/png', password: null }]
    const response = await openFolder()
    expect(response.status).toBe(200)
    const html = await response.text()
    // The rendered attributes escape & as &amp;.
    expect(html).toContain('href="/recipient-slug/Q&amp;A%20notes%20%232.png"')
    // The tile's picture is named by the file's ID, never by its name.
    expect(html).toContain(`src="/api/files/${fileId}/thumbnail?w=`)
    expect(html).not.toContain('/raw"')

    mocks.file.mockResolvedValueOnce({ ...file, urlPath })
    const redirectRes = await openFile(password)
    expect(redirectRes.status).toBe(307)
    const destination = new URL(
      redirectRes.headers.get('location')!,
      'https://flare.test'
    )
    expect(destination.pathname).toBe(page)
    expect(decodeURIComponent(destination.pathname)).toBe(urlPath)
    expect(destination.searchParams.get('password')).toBe(password)
  })
})
