import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { ShortLink } from '@/lib/links/url'
import { linksTools } from '@/lib/mcp/tools/links'

import { callerOf } from './harness'

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  find: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  remove: vi.fn(),
}))
vi.mock('@/lib/links/service', () => ({
  listAccountShortLinks: mocks.list,
  findAccountShortLink: mocks.find,
  createShortLink: mocks.create,
  updateOwnShortLink: mocks.update,
  deleteAccountShortLink: mocks.remove,
}))

const call = callerOf(linksTools)

const link = (index: number, fields: Partial<ShortLink> = {}): ShortLink => ({
  id: `link-${index}`,
  shortCode: `code${String(index).padStart(2, '0')}`,
  targetUrl: `https://example.com/page/${index}`,
  clicks: index,
  createdAt: '2026-09-20T12:00:00.000Z',
  userId: 'owner',
  ...fields,
})

beforeEach(() => {
  vi.resetAllMocks()
})

/** What the service answers for some of the account's links. */
const pageOf = (urls: ShortLink[], total = urls.length) => ({
  urls,
  pagination: { total, pages: 1, page: 1, limit: 20 },
})
/** The service's search among these links: by ID, else by code. */
const findAmong =
  (links: ShortLink[]) =>
  async (userId: string, named: { id: string; shortCode: string }) =>
    links.find((one) => one.userId === userId && one.id === named.id) ??
    links.find(
      (one) => one.userId === userId && one.shortCode === named.shortCode
    ) ??
    null

describe('list_short_links', () => {
  it("answers the account's links with the address each one redirects from", async () => {
    mocks.list.mockResolvedValue(
      pageOf([
        link(1, { shortCode: 'aB3_dE', targetUrl: 'https://example.com/a' }),
      ])
    )
    const { structured } = await call('list_short_links', { query: ' docs ' })
    expect(mocks.list).toHaveBeenCalledExactlyOnceWith('owner', {
      offset: 0,
      limit: 20,
      search: 'docs',
    })
    expect(structured).toEqual({
      links: [
        {
          id: 'link-1',
          code: 'aB3_dE',
          short_url: 'https://flare.test/u/aB3_dE',
          target_url: 'https://example.com/a',
          clicks: 1,
          created_at: '2026-09-20T12:00:00.000Z',
        },
      ],
      total: 1,
    })
  })

  it('continues from the cursor, also with another limit', async () => {
    mocks.list.mockResolvedValue(pageOf([link(1)], 45))
    const first = await call('list_short_links', {})
    const second = await call('list_short_links', {
      cursor: first.structured.next_cursor,
      limit: 25,
    })
    expect(mocks.list).toHaveBeenLastCalledWith('owner', {
      offset: 20,
      limit: 25,
      search: '',
    })
    expect(second.structured).not.toHaveProperty('next_cursor')
  })

  it('refuses a cursor it did not give and a limit above 100', async () => {
    await expect(
      call('list_short_links', { cursor: 'not-a-cursor' })
    ).rejects.toThrow(/cursor is not valid/)
    expect(mocks.list).not.toHaveBeenCalled()
    await expect(call('list_short_links', { limit: 101 })).rejects.toThrow()
  })
})

describe('create_short_link', () => {
  it('shortens the URL as the route does and answers the short URL', async () => {
    mocks.create.mockResolvedValue(
      link(7, { shortCode: 'aB3_dE', targetUrl: 'https://example.com/a?b=c' })
    )
    const { structured, audit } = await call('create_short_link', {
      url: 'https://example.com/a?b=c',
    })
    expect(mocks.create).toHaveBeenCalledExactlyOnceWith(
      'owner',
      'https://example.com/a?b=c',
      undefined
    )
    expect(structured.link).toMatchObject({
      id: 'link-7',
      short_url: 'https://flare.test/u/aB3_dE',
      target_url: 'https://example.com/a?b=c',
    })
    expect(audit).toMatchObject({
      targetType: 'link',
      targetId: 'link-7',
      targetName: 'aB3_dE',
    })
  })

  it('refuses what the route refuses, before a link is made', async () => {
    // The server answers a schema refusal with its first issue's message.
    await expect(
      call('create_short_link', { url: 'ftp://example.com/file' })
    ).rejects.toMatchObject({
      name: 'ZodError',
      issues: [{ message: 'Only HTTP and HTTPS URLs are allowed' }],
    })
    await expect(
      call('create_short_link', { url: 'not a url' })
    ).rejects.toThrow()
    for (const bad of [
      'https://example.com/\u0000',
      'https://example.com/\r\nX-Inject: 1',
      'https://example.com/\u001f',
      'https://example.com/\u007f',
    ])
      await expect(
        call('create_short_link', { url: bad })
      ).rejects.toMatchObject({ name: 'ZodError' })
    expect(mocks.create).not.toHaveBeenCalled()
  })
})

describe('create_short_link with a chosen code', () => {
  it('passes the trimmed code to the service', async () => {
    mocks.create.mockResolvedValue(link(8, { shortCode: 'launch' }))
    const { structured } = await call('create_short_link', {
      url: 'https://example.com/launch',
      code: ' launch ',
    })
    expect(mocks.create).toHaveBeenCalledExactlyOnceWith(
      'owner',
      'https://example.com/launch',
      'launch'
    )
    expect(structured.link).toMatchObject({
      code: 'launch',
      short_url: 'https://flare.test/u/launch',
    })
  })

  it('takes a 64-character code with spaces around it, as the route does', async () => {
    const code = 'a'.repeat(64)
    mocks.create.mockResolvedValue(link(9, { shortCode: code }))
    await call('create_short_link', {
      url: 'https://example.com',
      code: `  ${code}  `,
    })
    expect(mocks.create).toHaveBeenCalledExactlyOnceWith(
      'owner',
      'https://example.com',
      code
    )
  })

  it('refuses a code the route refuses, before a link is made', async () => {
    await expect(
      call('create_short_link', { url: 'https://example.com', code: 'a/b' })
    ).rejects.toMatchObject({
      name: 'ZodError',
      issues: [{ message: 'Endings can use letters, numbers, - and _ only.' }],
    })
    expect(mocks.create).not.toHaveBeenCalled()
  })
})

describe('update_short_link', () => {
  const own = [
    link(1, { id: 'cm_first', shortCode: 'aB3_dE' }),
    link(2, { id: 'cm_second', shortCode: 'Zz9-_q' }),
  ]

  it.each([
    ['its ID', 'cm_second'],
    ['its code', 'Zz9-_q'],
    ['its short URL', 'https://flare.test/u/Zz9-_q'],
  ])(
    'finds the link by %s and changes only where it leads',
    async (_how, value) => {
      mocks.find.mockImplementation(findAmong(own))
      mocks.update.mockResolvedValue({
        ...own[1],
        targetUrl: 'https://example.com/moved',
      })
      const { structured, audit } = await call('update_short_link', {
        link: value,
        url: 'https://example.com/moved',
      })
      expect(mocks.update).toHaveBeenCalledExactlyOnceWith(
        'owner',
        'cm_second',
        'https://example.com/moved'
      )
      expect(structured).toEqual({
        link: expect.objectContaining({
          id: 'cm_second',
          code: 'Zz9-_q',
          target_url: 'https://example.com/moved',
        }),
        previous_target_url: 'https://example.com/page/2',
      })
      expect(audit).toMatchObject({ targetType: 'link', targetId: 'cm_second' })
    }
  )

  it('refuses a target the route refuses, before looking anything up', async () => {
    await expect(
      call('update_short_link', {
        link: 'cm_first',
        url: 'javascript:alert(1)',
      })
    ).rejects.toMatchObject({ name: 'ZodError' })
    await expect(
      call('update_short_link', {
        link: 'cm_first',
        url: 'https://example.com/\u0000',
      })
    ).rejects.toMatchObject({ name: 'ZodError' })
    expect(mocks.find).not.toHaveBeenCalled()
    expect(mocks.update).not.toHaveBeenCalled()
  })

  it('rejects NUL bytes in link reference without querying the database', async () => {
    await expect(
      call('update_short_link', {
        link: 'bad\0link',
        url: 'https://example.com',
      })
    ).rejects.toMatchObject({ name: 'ToolError' })
    expect(mocks.find).not.toHaveBeenCalled()
    expect(mocks.update).not.toHaveBeenCalled()
  })

  it("answers a link that isn't this account's like one that doesn't exist", async () => {
    mocks.find.mockImplementation(findAmong(own))
    await expect(
      call('update_short_link', {
        link: 'someone-elses',
        url: 'https://example.com',
      })
    ).rejects.toMatchObject({
      name: 'ToolError',
      message: expect.stringContaining('list_short_links'),
    })
    expect(mocks.update).not.toHaveBeenCalled()
  })
})

describe('delete_short_link', () => {
  const own = [
    link(1, { id: 'cm_first', shortCode: 'aB3_dE' }),
    link(2, { id: 'cm_second', shortCode: 'Zz9-_q' }),
  ]
  beforeEach(() => {
    mocks.find.mockImplementation(findAmong(own))
  })

  it.each([
    ['its ID', 'cm_second'],
    ['its code', 'Zz9-_q'],
    ['its short URL', 'https://flare.test/u/Zz9-_q'],
    ['its short path', '/u/Zz9-_q'],
  ])('deletes the link named by %s', async (_how, value) => {
    const { structured, audit } = await call('delete_short_link', {
      link: value,
    })
    expect(mocks.remove).toHaveBeenCalledExactlyOnceWith('owner', 'cm_second')
    expect(structured).toEqual({
      id: 'cm_second',
      code: 'Zz9-_q',
      target_url: 'https://example.com/page/2',
    })
    expect(audit).toMatchObject({
      targetType: 'link',
      targetId: 'cm_second',
      targetName: 'Zz9-_q',
    })
  })

  it('answers a code of another account, or of no link, the same way without deleting', async () => {
    for (const value of ['cm_other', 'zz9-_q', 'https://flare.test/u/nope12'])
      await expect(
        call('delete_short_link', { link: value })
      ).rejects.toMatchObject({
        name: 'ToolError',
        message: expect.stringContaining('list_short_links'),
      })
    expect(mocks.remove).not.toHaveBeenCalled()
  })

  it('rejects NUL bytes in delete_short_link without querying the database', async () => {
    await expect(
      call('delete_short_link', { link: 'bad\0code' })
    ).rejects.toMatchObject({ name: 'ToolError' })
    expect(mocks.find).not.toHaveBeenCalled()
    expect(mocks.remove).not.toHaveBeenCalled()
  })
})
