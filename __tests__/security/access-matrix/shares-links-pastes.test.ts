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
  matrixOwnerUrlId,
  requireMatrixDatabaseUrl,
  resetMatrixDatabase,
  sessionFor,
} from './helpers'

const sessionMock = vi.hoisted(() => ({
  current: null as ReturnType<typeof sessionFor> | null,
}))
vi.mock('@/lib/auth', () => ({
  authOptions: {},
  getAccessSession: vi.fn(async () => sessionMock.current),
}))
vi.mock('@/lib/auth/server', () => ({
  getServerSession: vi.fn(async () => sessionMock.current),
}))

const databaseUrl = requireMatrixDatabaseUrl('shares')
const suite = databaseUrl ? describe : describe.skip

vi.setConfig({ testTimeout: 30_000 })

suite.sequential(
  'Access matrix: shared folders, short links, oEmbed, file settings, and pastes',
  () => {
    let prisma: typeof import('@/lib/database/prisma').prisma
    let auditMod: typeof import('@/lib/audit')
    let shortRedirectRoute: typeof import('@/app/(shorturl)/u/[shortCode]/route')
    let urlsRoute: typeof import('@/app/api/urls/route')
    let urlIdRoute: typeof import('@/app/api/urls/[id]/route')
    let oembedRoute: typeof import('@/app/api/oembed/route')
    let filesRoute: typeof import('@/app/api/files/route')
    let fileIdRoute: typeof import('@/app/api/files/[id]/route')
    let fileNameRoute: typeof import('@/app/api/files/[id]/name/route')
    let fileExpiryRoute: typeof import('@/app/api/files/[id]/expiry/route')
    let folderIdRoute: typeof import('@/app/api/folders/[id]/route')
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
      auditMod = await import('@/lib/audit')
      shortRedirectRoute = await import('@/app/(shorturl)/u/[shortCode]/route')
      urlsRoute = await import('@/app/api/urls/route')
      urlIdRoute = await import('@/app/api/urls/[id]/route')
      oembedRoute = await import('@/app/api/oembed/route')
      filesRoute = await import('@/app/api/files/route')
      fileIdRoute = await import('@/app/api/files/[id]/route')
      fileNameRoute = await import('@/app/api/files/[id]/name/route')
      fileExpiryRoute = await import('@/app/api/files/[id]/expiry/route')
      folderIdRoute = await import('@/app/api/folders/[id]/route')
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
      const otherUnshare = await folderIdRoute.PATCH(
        new Request(`${MATRIX_ORIGIN}/api/folders/${rootFolder.id}`, {
          method: 'PATCH',
          headers: {
            origin: MATRIX_ORIGIN,
            'content-type': 'application/json',
          },
          body: JSON.stringify({ sharing: false }),
        }),
        { params: Promise.resolve({ id: rootFolder.id }) }
      )
      expect(otherUnshare.status).toBe(404)

      // Owner unshares folder -> shareToken stops resolving immediately
      sessionMock.current = sessionFor(world.users.owner, DEFAULT_PERMISSIONS)
      const ownerUnshare = await folderIdRoute.PATCH(
        new Request(`${MATRIX_ORIGIN}/api/folders/${rootFolder.id}`, {
          method: 'PATCH',
          headers: {
            origin: MATRIX_ORIGIN,
            'content-type': 'application/json',
          },
          body: JSON.stringify({ sharing: false }),
        }),
        { params: Promise.resolve({ id: rootFolder.id }) }
      )
      expect(ownerUnshare.status).toBe(200)
      expect(await sharedFolderMod.getSharedFolder(shareToken, 1)).toBeNull()
      expect(
        await deliveryMod.findFile(
          { id: pubFile.id, sharedFolder: shareToken },
          { id: true }
        )
      ).toBeNull()
    })

    it('enforces short-link ownership, token scopes, scheme validation, and public redirect', async () => {
      // Anonymous rejected on /api/urls
      expect(
        (await urlsRoute.GET(new Request(`${MATRIX_ORIGIN}/api/urls`))).status
      ).toBe(401)

      // Wrong scope token (files:upload) rejected on GET /api/urls
      expect(
        (
          await urlsRoute.GET(
            new Request(`${MATRIX_ORIGIN}/api/urls`, {
              headers: { authorization: `Bearer ${FILES_UPLOAD_TOKEN}` },
            })
          )
        ).status
      ).toBe(401)

      // urls:read token can GET but NOT POST
      expect(
        (
          await urlsRoute.GET(
            new Request(`${MATRIX_ORIGIN}/api/urls`, {
              headers: { authorization: `Bearer ${URLS_READ_TOKEN}` },
            })
          )
        ).status
      ).toBe(200)
      expect(
        (
          await urlsRoute.POST(
            new Request(`${MATRIX_ORIGIN}/api/urls`, {
              method: 'POST',
              headers: {
                authorization: `Bearer ${URLS_READ_TOKEN}`,
                'content-type': 'application/json',
              },
              body: JSON.stringify({ url: 'https://example.com' }),
            })
          )
        ).status
      ).toBe(401)

      // javascript: scheme rejected
      expect(
        (
          await urlsRoute.POST(
            new Request(`${MATRIX_ORIGIN}/api/urls`, {
              method: 'POST',
              headers: {
                authorization: `Bearer ${URLS_WRITE_TOKEN}`,
                'content-type': 'application/json',
              },
              body: JSON.stringify({ url: 'javascript:alert(1)' }),
            })
          )
        ).status
      ).toBe(400)

      // Owner creates link via urls:write token
      const created = await urlsRoute.POST(
        new Request(`${MATRIX_ORIGIN}/api/urls`, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${URLS_WRITE_TOKEN}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            url: 'https://example.com/landing',
            code: 'launch26',
          }),
        })
      )
      expect(created.status).toBe(200)
      const { data: link } = (await created.json()) as {
        data: { id: string; shortCode: string }
      }

      // Public /u/{shortCode} redirects and increments clicks
      const redir = await shortRedirectRoute.GET(
        new Request(`${MATRIX_ORIGIN}/u/launch26`),
        { params: Promise.resolve({ shortCode: 'launch26' }) }
      )
      expect(redir.status).toBe(307)
      expect(redir.headers.get('location')).toBe('https://example.com/landing')

      // Other user cannot list, PATCH, or DELETE owner's short link (even by ID)
      const otherList = await urlsRoute.GET(
        new Request(`${MATRIX_ORIGIN}/api/urls?id=${link.id}`, {
          headers: { authorization: `Bearer ${OTHER_URLS_WRITE}` },
        })
      )
      expect(otherList.status).toBe(401) // OTHER_URLS_WRITE lacks urls:read

      sessionMock.current = sessionFor(world.users.other, DEFAULT_PERMISSIONS)
      const otherGetById = await urlsRoute.GET(
        new Request(`${MATRIX_ORIGIN}/api/urls?id=${link.id}`)
      )
      expect(otherGetById.status).toBe(200)
      expect((await otherGetById.json()).data.urls).toEqual([])

      const otherPatch = await urlIdRoute.PATCH(
        new Request(`${MATRIX_ORIGIN}/api/urls/${link.id}`, {
          method: 'PATCH',
          headers: {
            origin: MATRIX_ORIGIN,
            'content-type': 'application/json',
          },
          body: JSON.stringify({ url: 'https://evil.example' }),
        }),
        { params: Promise.resolve({ id: link.id }) }
      )
      expect(otherPatch.status).toBe(403)

      const otherDel = await urlIdRoute.DELETE(
        new Request(`${MATRIX_ORIGIN}/api/urls/${link.id}`, {
          method: 'DELETE',
          headers: { origin: MATRIX_ORIGIN },
        }),
        { params: Promise.resolve({ id: link.id }) }
      )
      expect(otherDel.status).toBe(403)

      // Owner without links.delete CANNOT PATCH destination (needs both links.create and links.delete)
      await prisma.role.update({
        where: { id: world.roles.everyone.id },
        data: {
          permissions: DEFAULT_PERMISSIONS.filter((p) => p !== 'links.delete'),
        },
      })
      sessionMock.current = sessionFor(world.users.owner, ['links.create'])
      const noDeletePatch = await urlIdRoute.PATCH(
        new Request(`${MATRIX_ORIGIN}/api/urls/${link.id}`, {
          method: 'PATCH',
          headers: {
            origin: MATRIX_ORIGIN,
            'content-type': 'application/json',
          },
          body: JSON.stringify({ url: 'https://example.com/v2' }),
        }),
        { params: Promise.resolve({ id: link.id }) }
      )
      expect(noDeletePatch.status).toBe(403)

      // Restore Everyone permissions before deleting
      await prisma.role.update({
        where: { id: world.roles.everyone.id },
        data: { permissions: [...DEFAULT_PERMISSIONS] },
      })

      // Deleting the link stops /u/{shortCode} immediately
      sessionMock.current = null
      const delRes = await urlIdRoute.DELETE(
        new Request(`${MATRIX_ORIGIN}/api/urls/${link.id}`, {
          method: 'DELETE',
          headers: { authorization: `Bearer ${URLS_WRITE_TOKEN}` },
        }),
        { params: Promise.resolve({ id: link.id }) }
      )
      expect(delRes.status).toBe(204)
      const goneRedir = await shortRedirectRoute.GET(
        new Request(`${MATRIX_ORIGIN}/u/launch26`),
        { params: Promise.resolve({ shortCode: 'launch26' }) }
      )
      expect(goneRedir.status).toBe(404)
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
      const ok = await oembedRoute.GET(
        new Request(
          `${MATRIX_ORIGIN}/api/oembed?url=${encodeURIComponent(`${MATRIX_ORIGIN}/${world.users.owner.urlId}/open.txt`)}`
        )
      )
      expect(ok.status).toBe(200)

      for (const slug of ['priv.txt', 'pw.txt']) {
        const res = await oembedRoute.GET(
          new Request(
            `${MATRIX_ORIGIN}/api/oembed?url=${encodeURIComponent(`${MATRIX_ORIGIN}/${world.users.owner.urlId}/${slug}`)}`
          )
        )
        expect(res.status).toBe(404)
      }

      const xml = await oembedRoute.GET(
        new Request(
          `${MATRIX_ORIGIN}/api/oembed?format=xml&url=${encodeURIComponent(`${MATRIX_ORIGIN}/${world.users.owner.urlId}/open.txt`)}`
        )
      )
      expect(xml.status).toBe(501)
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
          (
            await fileIdRoute.PATCH(
              new Request(`${MATRIX_ORIGIN}/api/files/${file.id}`, {
                method: 'PATCH',
                headers: {
                  authorization: `Bearer ${bearer}`,
                  'content-type': 'application/json',
                },
                body: JSON.stringify({ visibility: 'PUBLIC' }),
              }),
              { params: Promise.resolve({ id: file.id }) }
            )
          ).status
        ).toBe(401)
        expect(
          (
            await fileNameRoute.PATCH(
              new Request(`${MATRIX_ORIGIN}/api/files/${file.id}/name`, {
                method: 'PATCH',
                headers: {
                  authorization: `Bearer ${bearer}`,
                  'content-type': 'application/json',
                },
                body: JSON.stringify({ name: 'new.txt' }),
              }),
              { params: Promise.resolve({ id: file.id }) }
            )
          ).status
        ).toBe(401)
      }

      // Named token rejected on /api/files/{id}/expiry (not in named-token allowlist)
      expect(
        (
          await fileExpiryRoute.GET(
            new Request(`${MATRIX_ORIGIN}/api/files/${file.id}/expiry`, {
              headers: { authorization: `Bearer ${FILES_UPLOAD_TOKEN}` },
            }),
            { params: Promise.resolve({ id: file.id }) }
          )
        ).status
      ).toBe(401)

      // Other user and admin get 404 on owner-scoped /api/files/{id}, /name, /expiry, as for a missing file
      for (const actor of [
        sessionFor(world.users.other, DEFAULT_PERMISSIONS),
        sessionFor(world.users.admin, ALL_PERMISSIONS),
      ]) {
        sessionMock.current = actor
        expect(
          (
            await fileIdRoute.PATCH(
              new Request(`${MATRIX_ORIGIN}/api/files/${file.id}`, {
                method: 'PATCH',
                headers: {
                  origin: MATRIX_ORIGIN,
                  'content-type': 'application/json',
                },
                body: JSON.stringify({ visibility: 'PUBLIC' }),
              }),
              { params: Promise.resolve({ id: file.id }) }
            )
          ).status
        ).toBe(404)
        expect(
          (
            await fileNameRoute.PATCH(
              new Request(`${MATRIX_ORIGIN}/api/files/${file.id}/name`, {
                method: 'PATCH',
                headers: {
                  origin: MATRIX_ORIGIN,
                  'content-type': 'application/json',
                },
                body: JSON.stringify({ name: 'hijack.txt' }),
              }),
              { params: Promise.resolve({ id: file.id }) }
            )
          ).status
        ).toBe(404)
        expect(
          (
            await fileExpiryRoute.GET(
              new Request(`${MATRIX_ORIGIN}/api/files/${file.id}/expiry`),
              { params: Promise.resolve({ id: file.id }) }
            )
          ).status
        ).toBe(404)
      }

      // Cross-origin session write rejected on /api/files/{id}
      sessionMock.current = sessionFor(world.users.owner, DEFAULT_PERMISSIONS)
      expect(
        (
          await fileIdRoute.PATCH(
            new Request(`${MATRIX_ORIGIN}/api/files/${file.id}`, {
              method: 'PATCH',
              headers: {
                origin: EVIL_CORS_ORIGIN,
                'content-type': 'application/json',
              },
              body: JSON.stringify({ visibility: 'PUBLIC' }),
            }),
            { params: Promise.resolve({ id: file.id }) }
          )
        ).status
      ).toBe(403)

      // Owner renaming refuses path traversal / slash / extension swap
      expect(
        (
          await fileNameRoute.PATCH(
            new Request(`${MATRIX_ORIGIN}/api/files/${file.id}/name`, {
              method: 'PATCH',
              headers: {
                origin: MATRIX_ORIGIN,
                'content-type': 'application/json',
              },
              body: JSON.stringify({ name: '../evil.txt' }),
            }),
            { params: Promise.resolve({ id: file.id }) }
          )
        ).status
      ).toBe(400)
      expect(
        (
          await fileNameRoute.PATCH(
            new Request(`${MATRIX_ORIGIN}/api/files/${file.id}/name`, {
              method: 'PATCH',
              headers: {
                origin: MATRIX_ORIGIN,
                'content-type': 'application/json',
              },
              body: JSON.stringify({ name: 'report.html' }),
            }),
            { params: Promise.resolve({ id: file.id }) }
          )
        ).status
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
      const pasteDenied = await filesRoute.POST(
        new Request(`${MATRIX_ORIGIN}/api/files`, {
          method: 'POST',
          headers: {
            origin: MATRIX_ORIGIN,
            'x-flare-paste': 'true',
          },
          body: form,
        })
      )
      expect(pasteDenied.status).toBe(403)
    })
  }
)
