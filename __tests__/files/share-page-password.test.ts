import { renderFileSharePage } from '@/server/html/share-file'
import { hashSync } from 'bcryptjs'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { configureAuditWriter } from '@/lib/audit'
import { FILE_PASSWORD_ATTEMPTS } from '@/lib/files/password-attempts'

const mocks = vi.hoisted(() => ({
  update: vi.fn(),
  file: undefined as unknown,
}))

const password = 'share-page-password-1'
const file = {
  id: 'share-page-paused-file',
  name: 'contract.pdf',
  urlPath: '/owner/contract.pdf',
  visibility: 'PUBLIC',
  password: hashSync(password, 4),
  userId: 'owner',
  mimeType: 'application/pdf',
  size: 1,
  views: 0,
  uploadedAt: new Date('2026-10-01T00:00:00Z'),
  path: 'uploads/owner/contract.pdf',
  uploadOptions: null,
  folderId: null,
  user: { name: 'Owner', image: null, preferences: {} },
}

vi.mock('@/lib/auth', () => ({ getAccessSession: async () => null }))
vi.mock('@/lib/database/prisma', () => ({
  prisma: {
    file: { findUnique: async () => mocks.file, update: mocks.update },
  },
}))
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
          brand: {
            ...actual.DEFAULT_CONFIG.settings.customization.published.brand,
            name: 'Flare',
          },
          sharing: {
            ...actual.DEFAULT_CONFIG.settings.customization.published.sharing,
            showFooter: false,
            showFilename: true,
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

function open(guess: string | string[]) {
  const query = new URLSearchParams()
  if (Array.isArray(guess)) {
    for (const value of guess) query.append('password', value)
  } else {
    query.set('password', guess)
  }
  return renderFileSharePage(
    new Request(`http://share.example/owner/contract.pdf?${query}`, {
      headers: { 'x-real-ip': '203.0.113.90' },
    }),
    { userUrlId: 'owner', filename: 'contract.pdf' }
  )
}

beforeEach(() => {
  configureAuditWriter(async () => undefined)
  mocks.file = file
  mocks.update.mockReset()
})

describe('share page password pause', () => {
  it('shows a wait message instead of another wrong-password prompt', async () => {
    for (
      let attempt = 1;
      attempt <= FILE_PASSWORD_ATTEMPTS.perRequester;
      attempt++
    ) {
      const response = await open(`wrong-${attempt}`)
      expect(response.status).toBe(200)
      const html = await response.text()
      expect(html).toContain('That password didn’t match.')
    }

    const response = await open(password)
    expect(response.status).toBe(200)
    const html = await response.text()
    expect(html).toContain('Password-protected file')
    expect(html).toContain(
      'Too many incorrect passwords were entered for this file. Wait 15 min, then try again.'
    )
    expect(html).not.toContain('That password didn’t match.')
    expect(html).not.toContain(file.password)
    expect(html).not.toContain('<script type="module"')
  })
})

describe('share page views', () => {
  // Attempt limits are process-wide; use a file the pause test never touches.
  const viewed = { ...file, id: 'share-page-views-file' }
  beforeEach(() => {
    mocks.file = viewed
  })

  it('counts no view for the password form or a wrong password', async () => {
    await (await open('')).text()
    await (await open('not-the-password')).text()
    expect(mocks.update).not.toHaveBeenCalled()
  })

  it('counts no view for a private file hidden from the visitor', async () => {
    mocks.file = { ...viewed, visibility: 'PRIVATE', password: null }
    const response = await open('')
    expect(response.status).toBe(404)
    expect(mocks.update).not.toHaveBeenCalled()
  })

  it('counts one view once the visitor may see the file', async () => {
    const response = await open(password)
    expect(response.status).toBe(200)
    expect(mocks.update).toHaveBeenCalledOnce()
    expect(mocks.update).toHaveBeenCalledWith({
      where: { id: viewed.id },
      data: { views: { increment: 1 } },
    })
  })

  it('reads the first of repeated passwords', async () => {
    await open([password, 'not-the-password'])
    expect(mocks.update).toHaveBeenCalledOnce()
    mocks.update.mockReset()
    await open(['not-the-password', password])
    expect(mocks.update).not.toHaveBeenCalled()
  })
})
