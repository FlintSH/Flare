import { PATCH as rename } from '@/app/api/files/[id]/name/route'
import {
  DELETE as deleteOwn,
  PATCH as updateOwn,
} from '@/app/api/files/[id]/route'
import {
  DELETE as deleteModerated,
  PATCH as updateModerated,
} from '@/app/api/users/[id]/files/[fileId]/route'
import { GET as listModerated } from '@/app/api/users/[id]/files/route'
import { Prisma } from '@prisma/client'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { type AuditInput, configureAuditWriter } from '@/lib/audit'
import { type AuditContext, auditContext } from '@/lib/audit/context'
import {
  type FileAuthority,
  deleteFile,
  listAccountFiles,
  updateFileSettings,
} from '@/lib/files/manage'
import { loggers } from '@/lib/logger'
import { verifyPassword } from '@/lib/security/password-hash'

const mocks = vi.hoisted(() => {
  const tx = {
    $queryRaw: vi.fn(),
    file: { delete: vi.fn() },
    user: { update: vi.fn() },
    storageDeletion: { create: vi.fn(), deleteMany: vi.fn() },
  }
  return {
    tx,
    session: vi.fn(),
    removeBytes: vi.fn(),
    recordedStorage: vi.fn(),
    file: {
      findUnique: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
      count: vi.fn(),
      findMany: vi.fn(),
    },
  }
})
vi.mock('@/lib/auth', () => ({ getAccessSession: mocks.session }))
vi.mock('@/lib/database/prisma', () => ({
  prisma: {
    file: mocks.file,
    storageDeletion: mocks.tx.storageDeletion,
    $transaction: async (run: (client: typeof mocks.tx) => unknown) =>
      run({ ...mocks.tx, file: { ...mocks.file, ...mocks.tx.file } }),
  },
}))
vi.mock('@/lib/storage', () => ({
  getStorageProvider: async () => ({
    target: { provider: 'local' },
    deleteFile: mocks.removeBytes,
  }),
}))
vi.mock('@/lib/storage/target-provider', () => ({
  getStorageProviderForTarget: mocks.recordedStorage,
}))

const files = mocks.file
const owner: FileAuthority = { as: 'owner', userId: 'owner' }
const moderator: FileAuthority = { as: 'moderator', accountId: 'owner' }
const found = {
  id: 'file-one',
  name: 'meeting-notes.txt',
  userId: 'owner',
  path: 'owner/meeting-notes.txt',
  size: 12,
  storageTarget: null,
}
const stored = {
  id: 'file-one',
  name: 'meeting-notes.txt',
  urlPath: '/aB3x9/meeting-notes.txt',
  mimeType: 'text/plain',
  size: 12,
  visibility: 'PRIVATE',
  uploadedAt: new Date('2026-09-20T12:00:00.000Z'),
  userId: 'owner',
  path: 'owner/meeting-notes.txt',
  password: '$2b$10$stored-hash',
}
const answered = JSON.stringify({
  ...(({ password: _hash, ...metadata }) => metadata)(stored),
  hasPassword: true,
})
const events: Partial<AuditInput>[] = []

const request = (
  path: string,
  method: string,
  body?: unknown,
  headers: Record<string, string> = {}
) =>
  new Request(`https://flare.test${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
const own = { params: Promise.resolve({ id: 'file-one' }) }
/** Signs in `id` holding exactly these permissions. */
const signIn = (id: string, ...permissions: string[]) =>
  mocks.session.mockResolvedValue({ user: { id, permissions } })
const moderated = {
  params: Promise.resolve({ id: 'owner', fileId: 'file-one' }),
}

beforeEach(() => {
  vi.resetAllMocks()
  events.length = 0
  configureAuditWriter(async (event) => {
    events.push(event as Partial<AuditInput>)
  })
  signIn('owner', 'files.share', 'files.delete')
  files.findUnique.mockResolvedValue(found)
  files.update.mockResolvedValue(stored)
  mocks.tx.file.delete.mockResolvedValue(found)
  mocks.tx.storageDeletion.create.mockResolvedValue({ id: 'deletion' })
  mocks.tx.storageDeletion.deleteMany.mockResolvedValue({ count: 1 })
})

describe("the owner's file routes", () => {
  const patch = (body: unknown) =>
    updateOwn(request('/api/files/file-one', 'PATCH', body), own)

  it('answers the stored file without its hash', async () => {
    signIn('owner', 'files.share')
    const response = await patch({ visibility: 'PRIVATE', ignored: true })
    expect(response.status).toBe(200)
    expect(await response.text()).toBe(answered)

    files.update.mockResolvedValue({ ...stored, password: null })
    expect(await (await patch({})).json()).toMatchObject({ hasPassword: false })
  })

  it('writes only the fields a request sends, hashing a new password', async () => {
    await updateFileSettings(owner, 'file-one', { visibility: 'PRIVATE' })
    expect(files.update).toHaveBeenLastCalledWith({
      where: { id: 'file-one' },
      data: { visibility: 'PRIVATE' },
    })

    await updateFileSettings(owner, 'file-one', {
      password: 'correct horse battery',
    })
    const { data } = files.update.mock.lastCall![0]
    expect(Object.keys(data)).toEqual(['password'])
    expect(await verifyPassword('correct horse battery', data.password)).toBe(
      true
    )

    for (const password of ['', null]) {
      await updateFileSettings(owner, 'file-one', { password })
      expect(files.update).toHaveBeenLastCalledWith({
        where: { id: 'file-one' },
        data: { password: null },
      })
    }
  })

  it('checks the session and its permission before the body', async () => {
    // Had the route looked the file up first, each answer would be this 404.
    files.findUnique.mockResolvedValue(null)
    mocks.session.mockResolvedValue(null)
    const signedOut = await patch({ visibility: 'HIDDEN' })
    expect(signedOut.status).toBe(401)
    expect(await signedOut.json()).toEqual({ error: 'Authentication required' })
    signIn('owner', 'files.delete')
    const refused = await patch({ visibility: 'HIDDEN' })
    expect(refused.status).toBe(403)
    expect(await refused.json()).toEqual({ error: 'Permission denied' })
    signIn('owner', 'files.share')
    const invalid = await patch({ visibility: 'HIDDEN' })
    expect(invalid.status).toBe(400)
    expect(await invalid.json()).toEqual({ error: 'Invalid request body' })
  })

  it.each([
    ['a missing file', null, 404, 'File not found'],
    [
      "another account's file",
      { ...found, userId: 'other' },
      404,
      'File not found',
    ],
  ])('refuses %s', async (_case, file, status, error) => {
    files.findUnique.mockResolvedValue(file)
    for (const response of [
      await patch({ visibility: 'PUBLIC' }),
      await deleteOwn(request('/api/files/file-one', 'DELETE'), own),
    ]) {
      expect(response.status).toBe(status)
      expect(await response.json()).toEqual({ error })
    }
    expect(files.update).not.toHaveBeenCalled()
    expect(mocks.removeBytes).not.toHaveBeenCalled()
    expect(mocks.tx.file.delete).not.toHaveBeenCalled()
  })

  it('deletes with a success body and keeps its own failure message', async () => {
    const deleted = await deleteOwn(
      request('/api/files/file-one', 'DELETE'),
      own
    )
    expect(deleted.status).toBe(200)
    expect(await deleted.json()).toEqual({ success: true })

    vi.spyOn(loggers.api, 'error').mockImplementation(() => {})
    mocks.tx.file.delete.mockRejectedValue(new Error('database unavailable'))
    const failed = await deleteOwn(
      request('/api/files/file-one', 'DELETE'),
      own
    )
    expect(failed.status).toBe(500)
    expect(await failed.json()).toEqual({ error: 'Failed to delete file' })

    files.update.mockRejectedValue(new Error('database unavailable'))
    const notUpdated = await patch({ visibility: 'PUBLIC' })
    expect(notUpdated.status).toBe(500)
    expect(await notUpdated.json()).toEqual({ error: 'Failed to update file' })
  })
})

describe('the moderation file routes', () => {
  const patch = (body: unknown, headers?: Record<string, string>) =>
    updateModerated(
      request('/api/users/owner/files/file-one', 'PATCH', body, headers),
      moderated
    )
  const remove = () =>
    deleteModerated(
      request('/api/users/owner/files/file-one', 'DELETE'),
      moderated
    )

  beforeEach(() => {
    signIn('moderator', 'content.update', 'content.delete')
  })

  it('answers a missing or foreign file with 404 instead of failing', async () => {
    // The file belongs to another account than the one in the route, and a
    // lookup that names an account finds only that account's file.
    const foreign = { ...found, userId: 'other' }
    files.findUnique.mockImplementation(
      async ({ where }: { where: { userId?: string } }) =>
        (where.userId ?? foreign.userId) === foreign.userId ? foreign : null
    )
    const response = await patch({ visibility: 'PUBLIC' })
    expect(response.status).toBe(404)
    expect(await response.json()).toEqual({ error: 'File not found' })
    expect(files.update).not.toHaveBeenCalled()
    expect(events).toEqual([
      expect.objectContaining({
        action: 'http.patch',
        outcome: 'failure',
        status: 404,
      }),
    ])

    const deleted = await remove()
    expect(deleted.status).toBe(404)
    expect(await deleted.json()).toEqual({ error: 'File not found' })
    expect(mocks.removeBytes).not.toHaveBeenCalled()
    expect(mocks.tx.file.delete).not.toHaveBeenCalled()
  })

  it("changes the account's file and answers it without its hash", async () => {
    signIn('moderator', 'content.update')
    const response = await patch({ visibility: 'PRIVATE' })
    expect(response.status).toBe(200)
    expect(await response.text()).toBe(answered)
    expect(files.update).toHaveBeenCalledWith({
      where: { id: 'file-one', userId: 'owner' },
      data: { visibility: 'PRIVATE' },
    })
  })

  it('leaves the text read from the file out of the answer', async () => {
    files.update.mockResolvedValue({ ...stored, ocrText: 'a door code' })
    expect(await (await patch({})).text()).toBe(answered)

    signIn('owner', 'files.share')
    const response = await updateOwn(
      request('/api/files/file-one', 'PATCH', {}),
      own
    )
    expect(await response.text()).toBe(answered)
  })

  it('refuses unknown fields and foreign origins', async () => {
    const extra = await patch({ visibility: 'PRIVATE', ignored: true })
    expect(extra.status).toBe(400)
    expect(await extra.json()).toEqual({ error: 'Invalid file settings' })

    const foreign = await patch(
      { visibility: 'PRIVATE' },
      { Origin: 'https://foreign.test' }
    )
    expect(foreign.status).toBe(403)
    expect(await foreign.json()).toEqual({
      error: 'Cross-origin requests are not allowed.',
    })
    expect(files.update).not.toHaveBeenCalled()
  })

  it('deletes with an empty 204', async () => {
    signIn('moderator', 'content.delete')
    const response = await remove()
    expect(response.status).toBe(204)
    expect(await response.text()).toBe('')
    expect(mocks.tx.file.delete).toHaveBeenCalledWith({
      where: { id: 'file-one', userId: 'owner' },
    })
  })

  it('refuses a deletion without permission before it looks for the file', async () => {
    signIn('moderator', 'content.update')
    const response = await remove()
    expect(response.status).toBe(403)
    expect(files.findUnique).not.toHaveBeenCalled()
    expect(mocks.tx.file.delete).not.toHaveBeenCalled()
  })

  it('keeps its unexpected-failure body', async () => {
    vi.spyOn(loggers.api, 'error').mockImplementation(() => {})
    files.update.mockRejectedValue(new Error('database unavailable'))
    const response = await patch({ visibility: 'PUBLIC' })
    expect(response.status).toBe(500)
    expect(await response.json()).toEqual({ error: 'Internal server error' })
  })
})

it('answers 404 for a file deleted between the lookup and the change', async () => {
  const gone = new Prisma.PrismaClientKnownRequestError('No record was found', {
    code: 'P2025',
    clientVersion: 'test',
  })
  files.update.mockRejectedValue(gone)
  mocks.tx.file.delete.mockRejectedValue(gone)
  signIn(
    'owner',
    'files.share',
    'files.delete',
    'content.update',
    'content.delete'
  )
  const patch = (path: string) =>
    request(path, 'PATCH', { visibility: 'PRIVATE' })
  const remove = (path: string) => request(path, 'DELETE')
  const ownPath = '/api/files/file-one'
  const moderatedPath = '/api/users/owner/files/file-one'
  for (const response of [
    await updateOwn(patch(ownPath), own),
    await deleteOwn(remove(ownPath), own),
    await updateModerated(patch(moderatedPath), moderated),
    await deleteModerated(remove(moderatedPath), moderated),
  ]) {
    expect(response.status).toBe(404)
    expect(await response.json()).toEqual({ error: 'File not found' })
  }
  expect(mocks.removeBytes).not.toHaveBeenCalled()
  expect(mocks.tx.user.update).not.toHaveBeenCalled()
})

describe('deleting a file', () => {
  const remove = (authority: FileAuthority) => {
    const request: AuditContext = {}
    return auditContext
      .run(request, () => deleteFile(authority, 'file-one'))
      .then(() => request)
  }

  it('leaves storage untouched when the quota update rolls back the deletion', async () => {
    mocks.tx.user.update.mockRejectedValue(
      new Error('database connection dropped')
    )
    await expect(remove(owner)).rejects.toThrow('database connection dropped')
    expect(mocks.removeBytes).not.toHaveBeenCalled()
    expect(events).toEqual([])
  })

  it('keeps the recorded bucket when it is unavailable after a switch to local storage', async () => {
    const target = {
      provider: 's3',
      bucket: 'original',
      region: 'us-west-2',
      endpoint: '',
      forcePathStyle: false,
    }
    const file = {
      ...found,
      storageTarget: target,
      path: 'uploads/owner/old.txt',
    }
    files.findUnique.mockResolvedValue(file)
    mocks.tx.file.delete.mockResolvedValue(file)
    mocks.recordedStorage.mockRejectedValue(new Error('bucket unavailable'))
    vi.spyOn(loggers.files, 'error').mockImplementation(() => {})
    await remove(moderator)
    expect(mocks.removeBytes).not.toHaveBeenCalled()
    expect(mocks.recordedStorage).toHaveBeenCalledExactlyOnceWith(target)
    expect(mocks.tx.storageDeletion.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          path: file.path,
          ownerId: file.userId,
          target,
          provider: 's3',
        }),
      })
    )
    expect(mocks.tx.storageDeletion.deleteMany).not.toHaveBeenCalled()
    expect(events.map(({ action }) => action)).toEqual([
      'storage.delete_failed',
    ])
  })

  it('uses the path and size actually removed under the owner lock', async () => {
    const path = 'uploads/owner/replaced.txt'
    mocks.tx.file.delete.mockResolvedValue({ ...found, path, size: 3 })
    await remove(owner)
    expect(mocks.removeBytes).toHaveBeenCalledExactlyOnceWith(path)
    expect(mocks.tx.user.update).toHaveBeenCalledWith({
      where: { id: found.userId },
      data: { storageUsed: { decrement: 3 } },
    })
    expect(mocks.tx.storageDeletion.deleteMany).toHaveBeenCalledExactlyOnceWith(
      {
        where: { id: 'deletion', status: 'pending' },
      }
    )
  })

  it('records a missing object as already deleted and clears the retry', async () => {
    mocks.removeBytes.mockRejectedValue(
      Object.assign(new Error('missing'), { code: 'ENOENT' })
    )
    await remove(owner)
    expect(events.map(({ action }) => action)).toEqual(['storage.deleted'])
    expect(mocks.tx.storageDeletion.deleteMany).toHaveBeenCalledExactlyOnceWith(
      {
        where: { id: 'deletion', status: 'pending' },
      }
    )
  })

  it('keeps a successful storage audit if the database drops during acknowledgement', async () => {
    mocks.tx.storageDeletion.deleteMany.mockRejectedValue(
      new Error('database connection dropped')
    )
    const logged = vi.spyOn(loggers.files, 'warn').mockImplementation(() => {})
    await remove(owner)
    expect(mocks.removeBytes).toHaveBeenCalledExactlyOnceWith(found.path)
    expect(events.map(({ action }) => action)).toEqual(['storage.deleted'])
    expect(logged).toHaveBeenCalledOnce()
  })

  it.each([
    ['its owner', owner, { id: 'file-one' }],
    ['a moderator', moderator, { id: 'file-one', userId: 'owner' }],
  ])(
    'lets %s remove the bytes, the record and its storage use',
    async (_actor, authority, where) => {
      const request = await remove(authority)
      expect(mocks.removeBytes).toHaveBeenCalledWith('owner/meeting-notes.txt')
      expect(mocks.tx.$queryRaw).toHaveBeenCalledOnce()
      expect(mocks.tx.file.delete).toHaveBeenCalledWith({ where })
      expect(mocks.tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
        mocks.tx.file.delete.mock.invocationCallOrder[0]
      )
      expect(mocks.tx.user.update).toHaveBeenCalledWith({
        where: { id: 'owner' },
        data: { storageUsed: { decrement: 12 } },
      })
      expect(request).toMatchObject({
        targetType: 'file',
        targetId: 'file-one',
        targetName: 'meeting-notes.txt',
      })
      expect(events).toEqual([
        expect.objectContaining({
          action: 'storage.deleted',
          category: 'storage',
          outcome: 'success',
          targetId: 'file-one',
          targetName: 'meeting-notes.txt',
        }),
      ])
    }
  )

  it('deletes the record anyway when storage fails, and records why', async () => {
    const logged = vi.spyOn(loggers.files, 'error').mockImplementation(() => {})
    const failure = new Error('bucket unreachable')
    mocks.removeBytes.mockRejectedValue(failure)
    await remove(moderator)
    expect(events).toEqual([
      expect.objectContaining({
        action: 'storage.delete_failed',
        outcome: 'failure',
        targetId: 'file-one',
        details: expect.objectContaining({
          reason: 'Storage deletion failed; file metadata deletion continues',
          ownerId: 'owner',
        }),
      }),
    ])
    expect(logged).toHaveBeenCalledWith(
      'Error deleting file from storage',
      failure,
      { fileId: 'file-one', filePath: 'owner/meeting-notes.txt' }
    )
    expect(mocks.tx.file.delete).toHaveBeenCalledOnce()
    expect(mocks.tx.user.update).toHaveBeenCalledOnce()
    expect(mocks.tx.storageDeletion.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          ownerId: 'owner',
          path: found.path,
          provider: 'local',
          target: { provider: 'local' },
        }),
      })
    )
    expect(mocks.tx.storageDeletion.deleteMany).not.toHaveBeenCalled()
  })
})

describe('the moderation file list', () => {
  const list = (query: string) =>
    listModerated(
      new Request(`https://flare.test/api/users/member/files${query}`),
      { params: Promise.resolve({ id: 'member' }) }
    )

  beforeEach(() => {
    signIn('moderator', 'content.read')
  })

  it('keeps the list shape, the PROTECTED value and the default page size', async () => {
    const row = {
      id: 'file-one',
      name: 'meeting-notes.txt',
      mimeType: 'text/plain',
      size: 12,
      visibility: 'PRIVATE',
      uploadedAt: stored.uploadedAt,
      urlPath: '/aB3x9/meeting-notes.txt',
      isPaste: false,
    }
    const open = { ...row, id: 'file-two', visibility: 'PUBLIC' }
    files.count.mockResolvedValue(2)
    files.findMany.mockResolvedValue([
      { ...row, password: 'hash' },
      { ...open, password: null },
    ])
    const response = await list('?search=notes&visibility=PRIVATE&type=text/')
    expect(response.status).toBe(200)
    expect(await response.text()).toBe(
      JSON.stringify({
        files: [{ ...row, visibility: 'PROTECTED' }, open],
        pagination: { total: 2, pages: 1, page: 1, limit: 10 },
      })
    )
    expect(files.count).toHaveBeenCalledWith({
      where: expect.objectContaining({
        userId: 'member',
        visibility: 'PRIVATE',
        mimeType: { startsWith: 'text/' },
      }),
    })
  })

  it('filters by text, visibility in any letter case, and type prefix, newest first', async () => {
    const query = { page: 1, limit: 10, search: '', visibility: '', type: '' }
    files.count.mockResolvedValue(0)
    files.findMany.mockResolvedValue([])
    await listAccountFiles('member', {
      ...query,
      search: 'Notes',
      visibility: 'Private',
      type: 'image/',
    })
    const where = {
      userId: 'member',
      OR: [
        { name: { contains: 'Notes', mode: 'insensitive' } },
        { ocrText: { contains: 'Notes', mode: 'insensitive' } },
      ],
      visibility: 'PRIVATE',
      mimeType: { startsWith: 'image/' },
    }
    expect(files.count).toHaveBeenCalledWith({ where })
    expect(files.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where,
        orderBy: [{ uploadedAt: 'desc' }, { id: 'asc' }],
      })
    )
    await listAccountFiles('member', query)
    expect(files.count).toHaveBeenLastCalledWith({
      where: { userId: 'member' },
    })
  })

  it.each([
    ['?page=abc&limit=xyz', 25, { skip: 0, take: 10 }, { page: 1, limit: 10 }],
    ['?page=0&limit=-5', 25, { skip: 0, take: 10 }, { page: 1, limit: 10 }],
    [
      '?page=2&limit=1000',
      250,
      { skip: 100, take: 100 },
      { page: 2, limit: 100 },
    ],
    ['?page=40&limit=10', 25, { skip: 20, take: 10 }, { page: 3, limit: 10 }],
  ])(
    'answers %s with a page that exists, within the limits',
    async (query, total, window, pagination) => {
      files.count.mockResolvedValue(total)
      files.findMany.mockResolvedValue([])
      const response = await list(query)
      expect(response.status).toBe(200)
      expect((await response.json()).pagination).toMatchObject(pagination)
      expect(files.findMany).toHaveBeenCalledWith(
        expect.objectContaining(window)
      )
    }
  )

  it('answers an unknown visibility with 400 instead of failing', async () => {
    const response = await list('?visibility=PROTECTED')
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({
      error: 'visibility must be public or private',
    })
    expect(files.count).not.toHaveBeenCalled()
  })

  it('keeps its unexpected-failure body and logs the cause', async () => {
    const logged = vi.spyOn(loggers.api, 'error').mockImplementation(() => {})
    files.count.mockRejectedValue(new Error('database unavailable'))
    const response = await list('')
    expect(response.status).toBe(500)
    expect(await response.json()).toEqual({ error: 'Internal server error' })
    expect(logged).toHaveBeenCalledWith(
      'GET /api/users/[id]/files failed',
      expect.any(Error)
    )
  })
})

describe('renaming an upload', () => {
  const change = (name: string, headers?: Record<string, string>) =>
    rename(request('/api/files/file-one/name', 'PATCH', { name }, headers), own)

  it('only updates the owned display name', async () => {
    signIn('owner', 'files.update')
    files.updateMany.mockResolvedValue({ count: 1 })
    const response = await change('  Résumé.txt  ')
    expect(await response.json()).toEqual({ id: found.id, name: 'Résumé.txt' })
    const where = { id: found.id, userId: 'owner' }
    expect(files.findUnique).toHaveBeenCalledWith({
      where,
      select: { name: true },
    })
    expect(files.updateMany).toHaveBeenCalledWith({
      where,
      data: { name: 'Résumé.txt' },
    })
  })

  it.each([
    ['backup.tar.gz', 'renamed.gz'],
    ['backup.gz', 'renamed.tar.gz'],
    ['backup.TAR.GZ', 'renamed.GZ'],
  ])('prevents changing archive format from %s to %s', async (name, next) => {
    signIn('owner', 'files.update')
    files.findUnique.mockResolvedValue({ name })
    expect((await change(next)).status).toBe(400)
    expect(files.updateMany).not.toHaveBeenCalled()
  })

  it('keeps the complete archive suffix on rename', async () => {
    signIn('owner', 'files.update')
    files.findUnique.mockResolvedValue({ name: 'backup.Tar.Gz' })
    files.updateMany.mockResolvedValue({ count: 1 })
    expect((await change('renamed.Tar.Gz')).status).toBe(200)
  })

  it('requires an owner session with update permission', async () => {
    expect((await change('new.txt')).status).toBe(403)
    signIn('other', 'files.update')
    files.findUnique.mockResolvedValue(null)
    expect((await change('new.txt')).status).toBe(404)
    expect(
      (await change('new.txt', { Origin: 'https://other.example' })).status
    ).toBe(403)
    expect(
      (await change('new.txt', { Authorization: 'Bearer example' })).ok
    ).toBe(false)
    expect(files.updateMany).not.toHaveBeenCalled()
  })

  it.each([
    '   ',
    '../a.txt',
    'a\\b.txt',
    'a\n.txt',
    'x'.repeat(252) + '.txt',
    'a.exe',
    'a',
    'a.txt.',
  ])('rejects invalid names (%s)', async (name) => {
    signIn('owner', 'files.update')
    expect((await change(name)).status).toBe(400)
    expect(files.updateMany).not.toHaveBeenCalled()
  })
})
