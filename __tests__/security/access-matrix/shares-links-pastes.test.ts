import bcrypt from 'bcryptjs'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

import { ALL_PERMISSIONS, DEFAULT_PERMISSIONS } from '@/lib/permissions/catalog'

import {
  EVIL_CORS_ORIGIN,
  MATRIX_ORIGIN,
  type MatrixWorld,
  createNamedToken,
  loadMatrixApp,
  matrixOwnerUrlId,
  requireMatrixDatabaseUrl,
  resetMatrixDatabase,
  send,
  sessionFor,
  status,
} from './helpers'

const sessionMock = vi.hoisted(() => ({
  current: null as ReturnType<typeof sessionFor> | null,
}))
vi.mock('@/lib/auth', () => ({
  getAccessSession: vi.fn(async () => sessionMock.current),
}))
vi.mock('@/lib/auth/server', () => ({
  getServerSession: vi.fn(async () => sessionMock.current),
}))

const databaseUrl = requireMatrixDatabaseUrl('shares')
const suite = databaseUrl ? describe : describe.skip

suite.sequential(
  'Access matrix: shared folders, short links, oEmbed, file settings, and pastes',
  () => {
    let prisma: typeof import('@/lib/database/prisma').prisma
    let auditMod: typeof import('@/lib/audit')
    let sharedFolderMod: typeof import('@/lib/folders/shared')
    let deliveryMod: typeof import('@/lib/files/delivery')
    let world: MatrixWorld

    const URLS_READ_TOKEN = 'flr_matrix_urls_read_0123456789abcdefghijklm'
    const URLS_WRITE_TOKEN = 'flr_matrix_urls_write_0123456789abcdefghijkl'
    const FILES_UPLOAD_TOKEN = 'flr_matrix_files_upload_0123456789abcdefghij'
    const OTHER_URLS_WRITE = 'flr_matrix_other_urls_write_0123456789abcdef'

    beforeAll(async () => {
      vi.stubEnv('DATABASE_URL', databaseUrl!)
      vi.stubEnv('NEXTAUTH_URL', MATRIX_ORIGIN)
      vi.stubEnv(
        'NEXTAUTH_SECRET',
        'matrix-access-secret-of-at-least-32-characters-long'
      )

      prisma = (await import('@/lib/database/prisma')).prisma
      await loadMatrixApp()
      auditMod = await import('@/lib/audit')
      sharedFolderMod = await import('@/lib/folders/shared')
      deliveryMod = await import('@/lib/files/delivery')
      auditMod.configureAuditWriter(async () => {})
    })

    afterAll(async () => {
      await auditMod.auditSettled()
      await rm(join(process.cwd(), 'uploads', matrixOwnerUrlId()), {
        recursive: true,
        force: true,
      })
    })

    beforeEach(async () => {
      sessionMock.current = null
      world = await resetMatrixDatabase(prisma)
      await createNamedToken(prisma, world.users.owner.id, URLS_READ_TOKEN, [
        'urls:read',
      ])
      await createNamedToken(prisma, world.users.owner.id, URLS_WRITE_TOKEN, [
        'urls:write',
      ])
      await createNamedToken(prisma, world.users.owner.id, FILES_UPLOAD_TOKEN, [
        'files:upload',
      ])
      await createNamedToken(prisma, world.users.other.id, OTHER_URLS_WRITE, [
        'urls:write',
      ])
    })

    it('hides private files, subfolders, and protected filenames in shared folders and revokes immediately on unshare', async () => {
      const shareToken = 'sharedFolderToken1234567890abcd'
      const rootFolder = await prisma.vaultFolder.create({
        data: {
          name: 'Public Gallery',
          normalizedName: 'public gallery',
          userId: world.users.owner.id,
          shareToken,
        },
      })
      const subFolder = await prisma.vaultFolder.create({
        data: {
          name: 'Private Subfolder',
          normalizedName: 'private subfolder',
          userId: world.users.owner.id,
          parentId: rootFolder.id,
        },
      })

      const pwHash = await bcrypt.hash('FolderFilePass2026!', 4)
      const pubFile = await prisma.file.create({
        data: {
          name: 'visible.txt',
          urlPath: `/${world.users.owner.urlId}/visible.txt`,
          mimeType: 'text/plain',
          size: 0.001,
          path: `uploads/${matrixOwnerUrlId()}/visible.txt`,
          visibility: 'PUBLIC',
          userId: world.users.owner.id,
          folderId: rootFolder.id,
        },
      })
      const privFile = await prisma.file.create({
        data: {
          name: 'secret-in-folder.txt',
          urlPath: `/${world.users.owner.urlId}/secret-in-folder.txt`,
          mimeType: 'text/plain',
          size: 0.001,
          path: `uploads/${matrixOwnerUrlId()}/secret-in-folder.txt`,
          visibility: 'PRIVATE',
          userId: world.users.owner.id,
          folderId: rootFolder.id,
        },
      })
      const lockedFile = await prisma.file.create({
        data: {
          name: 'secret-salary-sheet.pdf',
          urlPath: `/${world.users.owner.urlId}/rand999.pdf`,
          mimeType: 'application/pdf',
          size: 0.5,
          path: `uploads/${matrixOwnerUrlId()}/rand999.pdf`,
          visibility: 'PUBLIC',
          password: pwHash,
          userId: world.users.owner.id,
          folderId: rootFolder.id,
        },
      })
      const subFile = await prisma.file.create({
        data: {
          name: 'nested-public.txt',
          urlPath: `/${world.users.owner.urlId}/nested-public.txt`,
          mimeType: 'text/plain',
          size: 0.001,
          path: `uploads/${matrixOwnerUrlId()}/nested-public.txt`,
          visibility: 'PUBLIC',
          userId: world.users.owner.id,
          folderId: subFolder.id,
        },
      })

      const view = await sharedFolderMod.getSharedFolder(shareToken, 1)
      expect(view).not.toBeNull()
      expect(view!.total).toBe(2) // pubFile + lockedFile ONLY
      expect(view!.files.map((f) => f.id)).not.toContain(privFile.id)
      expect(view!.files.map((f) => f.id)).not.toContain(subFile.id)

      const lockedRow = view!.files.find((f) => f.id === lockedFile.id)!
      expect(lockedRow.name).toBe('Password-protected file')
      expect(lockedRow.mimeType).toBeNull()
      expect(lockedRow.size).toBeNull()
      expect(lockedRow.thumbnail).toBeNull()
      expect(lockedRow.href).not.toContain('secret-salary-sheet')
      expect(lockedRow.href).not.toContain('rand999')

      // Direct sharedFolder locator refuses private and subfolder files
      expect(
        await deliveryMod.findFile(
          { id: privFile.id, sharedFolder: shareToken },
          { id: true }
        )
      ).toBeNull()
      expect(
        await deliveryMod.findFile(
          { id: subFile.id, sharedFolder: shareToken },
          { id: true }
        )
      ).toBeNull()
      expect(
        await deliveryMod.findFile(
          { id: pubFile.id, sharedFolder: shareToken },
          { id: true }
        )
      ).not.toBeNull()

      // Other user cannot unshare owner's folder
      sessionMock.current = sessionFor(world.users.other, DEFAULT_PERMISSIONS)

      expect(
        await status('PATCH', `/api/folders/${rootFolder.id}`, {
          json: { sharing: false },
        })
      ).toBe(404)

      // Owner unshares folder -> shareToken stops resolving immediately
      sessionMock.current = sessionFor(world.users.owner, DEFAULT_PERMISSIONS)
      expect(
        await status('PATCH', `/api/folders/${rootFolder.id}`, {
          json: { sharing: false },
        })
      ).toBe(200)
      expect(await sharedFolderMod.getSharedFolder(shareToken, 1)).toBeNull()
      expect(
        await deliveryMod.findFile(
          { id: pubFile.id, sharedFolder: shareToken },
          { id: true }
        )
      ).toBeNull()
    })

    it('leaves files past their recorded expiry out of shared folders and oEmbed', async () => {
      const shareToken = 'sharedFolderToken1234567890abcd'
      const { renderSharedFolderFilePage } =
        await import('@/server/html/share-folder')
      const uid = world.users.owner.urlId
      const folder = await prisma.vaultFolder.create({
        data: {
          name: 'Drops',
          normalizedName: 'drops',
          userId: world.users.owner.id,
          shareToken,
        },
      })
      const at = (hours: number) => new Date(Date.now() + hours * 3_600_000)
      // An offset and no seconds, as earlier versions stored a request's form.
      const local = (hours: number, offset = 5) =>
        `${at(hours + offset)
          .toISOString()
          .slice(0, 16)}${offset < 0 ? '-' : '+'}05:00`
      const options: Record<string, object | undefined> = {
        'no-options.txt': undefined,
        'never.txt': { expiresAt: null },
        'later.txt': { expiresAt: at(1).toISOString() },
        'later-offset.txt': { expiresAt: local(1) },
        'later-west.txt': { expiresAt: local(1, -5) },
        'public-again.txt': {
          expiresAt: at(-1).toISOString(),
          lastAppliedExpiryEvent: 'event-1',
        },
        'expired.txt': { expiresAt: at(-1).toISOString() },
        'expired-offset.txt': { expiresAt: local(-1) },
        'expired-offset-long-ago.txt': { expiresAt: local(-48) },
      }
      const ids: Record<string, string> = {}
      for (const [name, uploadOptions] of Object.entries(options))
        ids[name] = (
          await prisma.file.create({
            data: {
              name,
              urlPath: `/${uid}/${name}`,
              mimeType: 'text/plain',
              size: 0.001,
              path: `uploads/${matrixOwnerUrlId()}/${name}`,
              userId: world.users.owner.id,
              folderId: folder.id,
              uploadOptions,
            },
          })
        ).id

      const view = await sharedFolderMod.getSharedFolder(shareToken)
      expect(view!.files.map((file) => file.name).sort()).toEqual([
        'later-offset.txt',
        'later-west.txt',
        'later.txt',
        'never.txt',
        'no-options.txt',
        'public-again.txt',
      ])
      // An older record due within the last day is only left out of the list.
      expect(view!.total).toBe(7)

      const link = `/api/oembed?url=${encodeURIComponent(`${MATRIX_ORIGIN}/${uid}/`)}`
      const tile = async (name: string) =>
        (
          await renderSharedFolderFilePage(
            new Request(`${MATRIX_ORIGIN}/s/folders/${shareToken}/files/`),
            { token: shareToken, fileId: ids[name] }
          )
        ).status
      expect(await status('GET', `${link}later.txt`)).toBe(200)
      expect(await tile('later.txt')).toBe(307)
      expect(await status('GET', `${link}expired.txt`)).toBe(404)
      expect(await tile('expired.txt')).toBe(404)
    })

    it('enforces short-link ownership, token scopes, scheme validation, and public redirect', async () => {
      // Anonymous rejected on /api/urls
      expect(await status('GET', '/api/urls')).toBe(401)

      // Wrong scope token (files:upload) rejected on GET /api/urls
      expect(
        await status('GET', '/api/urls', { token: FILES_UPLOAD_TOKEN })
      ).toBe(401)

      // urls:read token can GET but NOT POST
      expect(await status('GET', '/api/urls', { token: URLS_READ_TOKEN })).toBe(
        200
      )
      expect(
        await status('POST', '/api/urls', {
          json: { url: 'https://example.com' },
          token: URLS_READ_TOKEN,
        })
      ).toBe(401)

      // javascript: scheme rejected
      expect(
        await status('POST', '/api/urls', {
          json: { url: 'javascript:alert(1)' },
          token: URLS_WRITE_TOKEN,
        })
      ).toBe(400)

      // Owner creates link via urls:write token
      const created = await send('POST', '/api/urls', {
        json: { url: 'https://example.com/landing', code: 'launch26' },
        token: URLS_WRITE_TOKEN,
      })
      expect(created.status).toBe(200)
      const { data: link } = (await created.json()) as {
        data: { id: string; shortCode: string }
      }

      // Public /u/{shortCode} redirects and increments clicks
      const redir = await send('GET', '/u/launch26')
      expect(redir.status).toBe(307)
      expect(redir.headers.get('location')).toBe('https://example.com/landing')

      // Other user cannot list, PATCH, or DELETE owner's short link (even by ID)
      expect(
        await status('GET', `/api/urls?id=${link.id}`, {
          token: OTHER_URLS_WRITE,
        })
      ).toBe(401) // OTHER_URLS_WRITE lacks urls:read

      sessionMock.current = sessionFor(world.users.other, DEFAULT_PERMISSIONS)
      const otherGetById = await send('GET', `/api/urls?id=${link.id}`)
      expect(otherGetById.status).toBe(200)
      expect((await otherGetById.json()).data.urls).toEqual([])
      expect(
        await status('PATCH', `/api/urls/${link.id}`, {
          json: { url: 'https://evil.example' },
        })
      ).toBe(403)

      expect(await status('DELETE', `/api/urls/${link.id}`)).toBe(403)

      // Owner without links.delete CANNOT PATCH destination (needs both links.create and links.delete)
      await prisma.role.update({
        where: { id: world.roles.everyone.id },
        data: {
          permissions: DEFAULT_PERMISSIONS.filter((p) => p !== 'links.delete'),
        },
      })
      sessionMock.current = sessionFor(world.users.owner, ['links.create'])
      expect(
        await status('PATCH', `/api/urls/${link.id}`, {
          json: { url: 'https://example.com/v2' },
        })
      ).toBe(403)

      // Restore Everyone permissions before deleting
      await prisma.role.update({
        where: { id: world.roles.everyone.id },
        data: { permissions: [...DEFAULT_PERMISSIONS] },
      })

      // Deleting the link stops /u/{shortCode} immediately
      sessionMock.current = null
      expect(
        await status('DELETE', `/api/urls/${link.id}`, {
          token: URLS_WRITE_TOKEN,
        })
      ).toBe(204)

      expect(await status('GET', '/u/launch26')).toBe(404)
    })

    it('restricts /api/oembed to public unprotected files only', async () => {
      const pwHash = await bcrypt.hash('OembedPass2026!', 4)
      await prisma.file.createMany({
        data: [
          {
            name: 'open.txt',
            urlPath: `/${world.users.owner.urlId}/open.txt`,
            mimeType: 'text/plain',
            size: 0.001,
            path: `uploads/${matrixOwnerUrlId()}/open.txt`,
            visibility: 'PUBLIC',
            userId: world.users.owner.id,
          },
          {
            name: 'priv.txt',
            urlPath: `/${world.users.owner.urlId}/priv.txt`,
            mimeType: 'text/plain',
            size: 0.001,
            path: `uploads/${matrixOwnerUrlId()}/priv.txt`,
            visibility: 'PRIVATE',
            userId: world.users.owner.id,
          },
          {
            name: 'pw.txt',
            urlPath: `/${world.users.owner.urlId}/pw.txt`,
            mimeType: 'text/plain',
            size: 0.001,
            path: `uploads/${matrixOwnerUrlId()}/pw.txt`,
            visibility: 'PUBLIC',
            password: pwHash,
            userId: world.users.owner.id,
          },
        ],
      })

      // Even with an admin browser session, oEmbed refuses private and password-protected files
      sessionMock.current = sessionFor(world.users.admin, ALL_PERMISSIONS)
      expect(
        await status(
          'GET',
          `/api/oembed?url=${encodeURIComponent(`${MATRIX_ORIGIN}/${world.users.owner.urlId}/open.txt`)}`
        )
      ).toBe(200)

      for (const slug of ['priv.txt', 'pw.txt']) {
        expect(
          await status(
            'GET',
            `/api/oembed?url=${encodeURIComponent(`${MATRIX_ORIGIN}/${world.users.owner.urlId}/${slug}`)}`
          )
        ).toBe(404)
      }

      expect(
        await status(
          'GET',
          `/api/oembed?format=xml&url=${encodeURIComponent(`${MATRIX_ORIGIN}/${world.users.owner.urlId}/open.txt`)}`
        )
      ).toBe(501)
    })

    it('enforces session-only ownership and permissions on /api/files/{id}, /name, /expiry, and pastes', async () => {
      const file = await prisma.file.create({
        data: {
          name: 'report.txt',
          urlPath: `/${world.users.owner.urlId}/report.txt`,
          mimeType: 'text/plain',
          size: 0.001,
          path: `uploads/${matrixOwnerUrlId()}/report.txt`,
          visibility: 'PRIVATE',
          userId: world.users.owner.id,
        },
      })

      // Named token and legacy token rejected on PATCH/DELETE /api/files/{id} and /name
      for (const bearer of [
        FILES_UPLOAD_TOKEN,
        world.users.owner.uploadToken,
      ]) {
        expect(
          await status('PATCH', `/api/files/${file.id}`, {
            json: { visibility: 'PUBLIC' },
            token: bearer,
          })
        ).toBe(401)
        expect(
          await status('PATCH', `/api/files/${file.id}/name`, {
            json: { name: 'new.txt' },
            token: bearer,
          })
        ).toBe(401)
      }

      // Named token rejected on /api/files/{id}/expiry (not in named-token allowlist)
      expect(
        await status('GET', `/api/files/${file.id}/expiry`, {
          token: FILES_UPLOAD_TOKEN,
        })
      ).toBe(401)

      // Other user and admin get 404 on owner-scoped /api/files/{id}, /name, /expiry, as for a missing file
      for (const actor of [
        sessionFor(world.users.other, DEFAULT_PERMISSIONS),
        sessionFor(world.users.admin, ALL_PERMISSIONS),
      ]) {
        sessionMock.current = actor
        expect(
          await status('PATCH', `/api/files/${file.id}`, {
            json: { visibility: 'PUBLIC' },
          })
        ).toBe(404)
        expect(
          await status('PATCH', `/api/files/${file.id}/name`, {
            json: { name: 'hijack.txt' },
          })
        ).toBe(404)
        expect(await status('GET', `/api/files/${file.id}/expiry`)).toBe(404)
      }

      // Cross-origin session write rejected on /api/files/{id}
      sessionMock.current = sessionFor(world.users.owner, DEFAULT_PERMISSIONS)
      expect(
        await status('PATCH', `/api/files/${file.id}`, {
          json: { visibility: 'PUBLIC' },
          origin: EVIL_CORS_ORIGIN,
        })
      ).toBe(403)

      // Owner renaming refuses path traversal / slash / extension swap
      expect(
        await status('PATCH', `/api/files/${file.id}/name`, {
          json: { name: '../evil.txt' },
        })
      ).toBe(400)
      expect(
        await status('PATCH', `/api/files/${file.id}/name`, {
          json: { name: 'report.html' },
        })
      ).toBe(400)

      // Paste upload requires pastes.create permission
      await prisma.role.update({
        where: { id: world.roles.everyone.id },
        data: {
          permissions: DEFAULT_PERMISSIONS.filter((p) => p !== 'pastes.create'),
        },
      })
      sessionMock.current = sessionFor(
        world.users.owner,
        DEFAULT_PERMISSIONS.filter((p) => p !== 'pastes.create')
      )
      const form = new FormData()
      form.append(
        'file',
        new Blob(['hello paste'], { type: 'text/plain' }),
        'paste.txt'
      )

      expect(
        await status('POST', '/api/files', {
          headers: { 'x-flare-paste': 'true' },
          body: form,
        })
      ).toBe(403)
    })
  }
)
