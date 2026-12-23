import type { Prisma } from '@prisma/client'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { downloadTools } from '@/lib/mcp/tools/downloads'

import { type Caller, ORIGIN, callTool, refused } from './tool-call'

const URL_ = `${ORIGIN}/api/mcp/transfer/ticket`
const MB = 1024 * 1024

const mocks = vi.hoisted(() => ({
  aggregate: vi.fn(),
  findMany: vi.fn(),
  visual: vi.fn(),
  types: vi.fn(),
  setUrl: vi.fn(),
  account: vi.fn(),
}))
vi.mock('@/lib/database/prisma', () => ({
  prisma: {
    file: { aggregate: mocks.aggregate, findMany: mocks.findMany },
  },
}))
vi.mock('@/lib/search/visual/search', () => ({ visualMatchIds: mocks.visual }))
vi.mock('@/lib/files/list', () => ({ accountFileTypes: mocks.types }))
vi.mock('@/lib/mcp/transfer', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/mcp/transfer')>()),
  createDownloadSetUrl: mocks.setUrl,
}))
vi.mock('@/lib/mcp/moderation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/mcp/moderation')>()),
  resolveAccount: mocks.account,
}))

const create = (args: object, caller?: Caller) =>
  callTool(downloadTools, 'create_download_url', args, caller)
/** What the URL was made for: the set, and the account when it is another's. */
const made = () => mocks.setUrl.mock.calls.at(-1)!.slice(2)
const counted = () =>
  mocks.aggregate.mock.calls.at(-1)![0].where as Prisma.FileWhereInput

const finds = (files: number, size: number | null) =>
  mocks.aggregate.mockResolvedValue({ _count: files, _sum: { size } })

beforeEach(() => {
  vi.resetAllMocks()
  finds(2, 1.5)
  mocks.findMany.mockResolvedValue([{ id: 'f1' }, { id: 'f2' }])
  mocks.visual.mockResolvedValue([])
  mocks.types.mockResolvedValue(['image/png', 'text/plain'])
  mocks.setUrl.mockResolvedValue({
    url: URL_,
    expires_at: '2026-12-23T12:15:00.000Z',
  })
  mocks.account.mockResolvedValue({ id: 'sam', name: 'Sam' })
})

describe('create_download_url', () => {
  it('takes files by ID, counts those of this account, names the rest, and gives a command to save them', async () => {
    const { structured, audit } = await create({
      files: ['f1', 'f2', 'f1', 'sams'],
    })
    expect(counted()).toEqual({
      userId: 'owner',
      id: { in: ['f1', 'f2', 'sams'] },
    })
    expect(made()).toEqual([{ ids: ['f1', 'f2', 'sams'] }, undefined])
    expect(structured).toMatchObject({
      url: URL_,
      files: 2,
      size_bytes: 1.5 * MB,
      not_found: ['sams'],
    })
    expect(structured.command).toContain(URL_)
    expect(audit).toMatchObject({ targetType: 'file', targetName: '2 files' })
  })

  it('says nothing is missing when every file is there', async () => {
    const { structured } = await create({ files: ['f1', 'f2'] })
    expect(structured).not.toHaveProperty('not_found')
  })

  it('keeps filters as filters, so the URL has what they find when it is used', async () => {
    await create({ matching: { type: 'image', uploaded_by: 'agent' } })
    // The family, not the types there are now: another may be added.
    expect(made()).toEqual([
      {
        list: { query: '', filters: { byAgent: true }, type: 'image/' },
        seen: [],
      },
      undefined,
    ])
    expect(counted()).toMatchObject({
      AND: [{ uploadedByAgent: true }, { mimeType: { in: ['image/png'] } }],
    })
    // No filter at all is every file: this changes none of them.
    await create({ matching: {} })
    expect(counted()).toEqual({ userId: 'owner' })
    expect(made()[0]).toEqual({ list: { query: '', filters: {} }, seen: [] })
  })

  it('keeps the images that were found by what they show', async () => {
    mocks.visual.mockImplementation(async (user, query) =>
      user === 'owner' && query === 'a red bike' ? ['bike'] : []
    )
    await create({ matching: { query: 'a red bike' } })
    expect(made()[0]).toMatchObject({ seen: ['bike'] })
    expect(JSON.stringify(counted())).toContain('"in":["bike"]')
  })

  it('makes no URL when there is no file for it', async () => {
    finds(0, null)
    expect(await refused(create({ files: ['ghost'] }))).toContain(
      'None of these is a file of this account.'
    )
    expect(await refused(create({ matching: { query: 'x' } }))).toContain(
      'No file matches these filters in this account.'
    )
    // A type none of the files has finds none, rather than any.
    await refused(create({ matching: { type: 'audio' } }))
    expect(counted()).toEqual({ id: { in: [] } })
    expect(mocks.setUrl).not.toHaveBeenCalled()
  })

  it('needs exactly one way to name the files', async () => {
    await refused(create({}))
    await refused(create({ files: ['f1'], matching: {} }))
    expect(mocks.setUrl).not.toHaveBeenCalled()
  })

  it('writes no command around an address the shell would read', async () => {
    await refused(
      create({ files: ['f1'] }, { origin: 'https://flare.test/`id`' })
    )
    expect(mocks.setUrl).not.toHaveBeenCalled()
  })
})

describe('create_download_url for another account', () => {
  const moderator: Caller = { account: 'sam@flare.test' }

  it('reaches only the files of that account, and records whose they were', async () => {
    const { audit } = await create({ files: ['f1'] }, moderator)
    expect(counted()).toEqual({ userId: 'sam', id: { in: ['f1'] } })
    expect(made()).toEqual([{ ids: ['f1'] }, 'sam'])
    expect(audit).toMatchObject({ targetType: 'user', targetId: 'sam' })

    await create({ matching: { query: 'plan', type: 'image' } }, moderator)
    expect(counted()).toMatchObject({
      userId: 'sam',
      mimeType: { startsWith: 'image/' },
    })
    expect(made()).toEqual([
      { listing: { search: 'plan', type: 'image/', visibility: '' } },
      'sam',
    ])
    // The moderator's own files and model are not asked about Sam's.
    expect(mocks.types).not.toHaveBeenCalled()
    expect(mocks.visual).not.toHaveBeenCalled()
  })

  it('refuses the filters that read what only its owner sees', async () => {
    expect(
      await refused(
        create({ matching: { folder: 'Work', tag: 'Old' } }, moderator)
      )
    ).toContain('leave out `folder`, `tag`')
    expect(mocks.setUrl).not.toHaveBeenCalled()
  })

  it('needs the permission to moderate', async () => {
    await refused(
      create(
        { files: ['f1'] },
        { ...moderator, scopes: ['files:read', 'files:content'] }
      ),
      'denied'
    )
    expect(mocks.account).not.toHaveBeenCalled()
  })
})
