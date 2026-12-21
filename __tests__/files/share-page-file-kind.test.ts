import {
  type ShareIslandProps,
  renderFileSharePage,
} from '@/server/html/share-file'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { configureAuditWriter } from '@/lib/audit'

const mocks = vi.hoisted(() => ({
  showFilename: false,
  file: undefined as unknown,
}))

const paste = {
  id: 'share-page-paste',
  name: 'csv_to_json.py',
  urlPath: '/owner/csv_to_json.py',
  visibility: 'PUBLIC',
  password: null,
  userId: 'owner',
  mimeType: 'text/plain',
  size: 897,
  views: 0,
  uploadedAt: new Date('2026-10-01T00:00:00Z'),
  path: 'uploads/owner/csv_to_json.py',
  uploadOptions: null,
  folderId: null,
  user: { name: 'Owner', image: null, preferences: {} },
}

vi.mock('@/lib/auth', () => ({ getAccessSession: async () => null }))
vi.mock('@/lib/database/prisma', () => ({
  prisma: {
    file: {
      findUnique: async () => mocks.file,
      update: async () => mocks.file,
    },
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
            showFilename: mocks.showFilename,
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

function unescapeAttr(raw: string): string {
  return raw
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&')
}

function readIslandFile(html: string): ShareIslandProps['file'] | null {
  const match = /id="flare-share-island"[^>]*data-props="([^"]+)"/.exec(html)
  if (!match) return null
  return (JSON.parse(unescapeAttr(match[1])) as ShareIslandProps).file
}

async function open(file: typeof paste) {
  mocks.file = file
  const filename = file.urlPath.split('/').pop()!
  const response = await renderFileSharePage(
    new Request(`http://share.example/owner/${encodeURIComponent(filename)}`, {
      headers: { 'x-real-ip': '203.0.113.91' },
    }),
    { userUrlId: 'owner', filename }
  )
  expect(response.status).toBe(200)
  const html = await response.text()
  return { html, viewerFile: readIslandFile(html) }
}

beforeEach(() => {
  configureAuditWriter(async () => undefined)
})

describe('share page file kind', () => {
  it('names the language from the real filename when filenames are hidden', async () => {
    mocks.showFilename = false
    const { html, viewerFile } = await open(paste)

    expect(viewerFile).toMatchObject({
      name: 'Shared file',
      kind: 'text',
      language: 'python',
    })
    // The stored path appears only in URL attributes, never in headings or labels.
    expect(/<h1[^>]*>([^<]*)<\/h1>/.exec(html)?.[1]).toBe('Python')
    expect(html).not.toContain('download="csv_to_json.py"')
  })

  it('names the language from the shown filename too', async () => {
    mocks.showFilename = true
    const { viewerFile } = await open(paste)

    expect(viewerFile).toMatchObject({
      name: 'csv_to_json.py',
      kind: 'text',
      language: 'python',
    })
  })

  // The viewer used to look for ".csv" in the name it was given, which is
  // "Shared file" when filenames are hidden.
  it('shows a CSV stored under a spreadsheet type as a table when filenames are hidden', async () => {
    mocks.showFilename = false
    const { viewerFile } = await open({
      ...paste,
      id: 'share-page-csv',
      name: 'Quarterly report.csv',
      urlPath: '/owner/Quarterly-report.csv',
      mimeType: 'application/vnd.ms-excel',
    })

    expect(viewerFile).toMatchObject({
      name: 'Shared file',
      kind: 'csv',
    })
  })

  it('recognizes a RAR archive by its real name when filenames are hidden', async () => {
    mocks.showFilename = false
    const { html, viewerFile } = await open({
      ...paste,
      id: 'share-page-rar',
      name: 'backup.rar',
      urlPath: '/owner/backup.rar',
      mimeType: 'application/octet-stream',
    })

    // Unsupported archives render zero-JS with no island mount.
    expect(viewerFile).toBeNull()
    expect(html).not.toContain('<script type="module"')
    expect(html).toContain('RAR archive')
    expect(html).toContain('this one to open it on your device')
    expect(html).toContain('download="Shared file"')
  })

  it('sends the archive format the browser reads', async () => {
    mocks.showFilename = false
    const { viewerFile } = await open({
      ...paste,
      id: 'share-page-tgz',
      name: 'site.tgz',
      urlPath: '/owner/site.tgz',
      mimeType: 'application/octet-stream',
    })

    expect(viewerFile).toMatchObject({
      kind: 'archive',
      archiveFormat: 'tar.gz',
    })
  })
})
