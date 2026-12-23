import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { HttpError } from '@/lib/http/errors'
import { loggers } from '@/lib/logger'
import type { ToolName } from '@/lib/mcp/catalog'
import { organizeTools } from '@/lib/mcp/tools/organize'
import { accountListing } from '@/lib/mcp/tools/selection'
import { DEFAULT_PERMISSIONS } from '@/lib/permissions/catalog'

import { type Caller, callTool, refused } from './tool-call'

// Which files each filter finds is checked against PostgreSQL, in
// tools-database.test.ts. This is what the tools do with the files found.
type File = { id: string; name: string }
const mocks = vi.hoisted(() => ({
  /** The files the filters match; those a call names by ID are there too. */
  library: [] as { id: string; name: string }[],
  counted: vi.fn(),
  move: vi.fn(),
  changeTags: vi.fn(),
  schedule: vi.fn(),
  cancel: vi.fn(),
  settings: vi.fn(),
  remove: vi.fn(),
  account: vi.fn(),
  /** Whether a file still matches the filters when its turn comes. */
  matches: vi.fn(),
}))
vi.mock('@/lib/database/prisma', () => ({
  prisma: {
    file: {
      findMany: async ({
        where,
        take,
      }: {
        where: { id?: { in: string[] } }
        take?: number
      }) => {
        if (where.id)
          return mocks.library.filter(({ id }) => where.id!.in.includes(id))
        mocks.counted()
        return mocks.library.slice(0, take)
      },
      count: async ({ where }: { where: { AND?: object[] } }) => {
        // One file is asked for with the filters of the call around it.
        const [filters, one] = (where.AND ?? []) as [object, { id?: string }?]
        return one?.id
          ? Number(mocks.matches(one.id, filters))
          : mocks.library.length
      },
    },
    $transaction: (work: (tx: object) => unknown) => work({}),
  },
}))
vi.mock('@/lib/search/visual/search', () => ({
  visualMatchIds: async () => [],
}))
vi.mock('@/lib/files/list', () => ({ accountFileTypes: async () => [] }))
vi.mock('@/lib/folders/service', () => ({
  listFolders: async () => [
    { id: 'f-work', name: 'Work', parentId: null, fileCount: 0 },
  ],
  moveFilesToFolder: mocks.move,
}))
vi.mock('@/lib/tags/manage', () => ({
  listTags: async () => [
    { id: 't-old', name: 'Old' },
    { id: 't-new', name: 'New' },
  ],
}))
vi.mock('@/lib/tags/service', () => ({ changeFileTags: mocks.changeTags }))
vi.mock('@/lib/tags/membership', () => ({ fileTagMembership: vi.fn() }))
vi.mock('@/lib/files/expiry', () => ({
  scheduleFileExpiration: mocks.schedule,
  cancelFileExpiration: mocks.cancel,
}))
vi.mock('@/lib/files/manage', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/files/manage')>()),
  updateFileSettings: mocks.settings,
  deleteFile: mocks.remove,
}))
vi.mock('@/lib/mcp/moderation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/mcp/moderation')>()),
  resolveAccount: mocks.account,
}))

const files = (count: number): File[] =>
  Array.from({ length: count }, (_, index) => ({
    id: `f${index + 1}`,
    name: `${index + 1}.png`,
  }))
const call = (name: ToolName, args: object, caller?: Caller) =>
  callTool(organizeTools, name, args, caller)
/** Every way to change files by filters, and what each needs besides them. */
const CHANGES = [
  ['move_files', { folder: 'Work' }],
  ['tag_files', { add: ['New'] }],
  ['set_file_expiry', { expires_at: null }],
  ['set_file_sharing', { visibility: 'private' }],
  ['delete_files', {}],
] as const satisfies [ToolName, object][]
const services = () => [
  mocks.move,
  mocks.changeTags,
  mocks.cancel,
  mocks.settings,
  mocks.remove,
]
const nothingChanged = () =>
  services().forEach((service) => expect(service).not.toHaveBeenCalled())

beforeEach(() => {
  vi.resetAllMocks()
  vi.spyOn(loggers.api, 'error').mockImplementation(() => {})
  mocks.library = files(3)
  mocks.matches.mockReturnValue(true)
  mocks.move.mockImplementation(async (_user, { fileIds }) => fileIds.length)
  mocks.schedule.mockImplementation(
    async (_user, _id, { expiresAt }) => new Date(expiresAt)
  )
  mocks.settings.mockImplementation(async (_as, id) => ({
    id,
    visibility: 'PRIVATE',
    hasPassword: false,
    urlPath: `/alex/${id}`,
  }))
})
afterEach(() => {
  vi.useRealTimers()
})

describe.each(CHANGES)('%s on files named by filters', (name, rest) => {
  it('changes nothing without the number of files the caller counted', async () => {
    expect(
      await refused(call(name, { matching: { query: 'log' }, ...rest }))
    ).toContain('`expected_total`')
    for (const wrong of [2, 4])
      expect(
        await refused(
          call(name, {
            matching: { query: 'log' },
            expected_total: wrong,
            ...rest,
          })
        )
      ).toContain(`match 3 files, not ${wrong}`)
    nothingChanged()
  })

  it.each([
    ['no filter', {}],
    [
      'only blank ones',
      { query: '', type: ' ', folder: '', uploaded_after: '' },
    ],
  ])('refuses %s, which would mean every file', async (_what, matching) => {
    expect(
      await refused(call(name, { matching, expected_total: 3, ...rest }))
    ).toContain('every file')
    expect(mocks.counted).not.toHaveBeenCalled()
    nothingChanged()
  })

  it.each(['uploaded_after', 'uploaded_before'])(
    'refuses a %s that is no date by the name the caller gave it',
    async (field) => {
      expect(
        await refused(
          call(name, {
            matching: { [field]: 'last week' },
            expected_total: 3,
            ...rest,
          })
        )
      ).toContain(`\`${field}\` must be a date`)
      nothingChanged()
    }
  )

  it.each(['0000-01-01', '0999-12-31T23:59:59Z', '9999-12-31T23:59:59-23:59'])(
    'refuses %s, a time the database cannot hold',
    async (time) => {
      for (const field of ['uploaded_after', 'uploaded_before'])
        expect(
          await refused(
            call(name, {
              matching: { [field]: time },
              expected_total: 3,
              ...rest,
            })
          )
        ).toContain(`\`${field}\` must be a date`)
      nothingChanged()
    }
  )

  it('refuses more files than one call takes, whatever the number given', async () => {
    mocks.library = files(1200)
    expect(
      await refused(
        call(name, {
          matching: { query: 'log' },
          expected_total: 1000,
          ...rest,
        })
      )
    ).toContain('match 1200 files')
    await expect(
      call(name, { matching: { query: 'log' }, expected_total: 1200, ...rest })
    ).rejects.toThrow()
    nothingChanged()
  })

  it('refuses both ways of naming files at once, and neither', async () => {
    await refused(
      call(name, {
        files: ['f1'],
        matching: { query: 'log' },
        expected_total: 3,
        ...rest,
      })
    )
    await refused(call(name, rest))
    nothingChanged()
  })
})

describe('a batch of files named by filters', () => {
  const matching = { query: 'log' }

  it('moves all of them at once, and gives or takes each tag for all of them at once', async () => {
    mocks.library = files(230)
    const fileIds = mocks.library.map(({ id }) => id)
    const tagged = await call('tag_files', {
      matching,
      expected_total: 230,
      add: ['New'],
      remove: ['Old'],
    })
    expect(tagged.structured).toEqual({ matched: { ok: 230 } })
    expect(mocks.changeTags.mock.calls).toEqual([
      ['owner', { fileIds, tagId: 't-new', action: 'add' }],
      ['owner', { fileIds, tagId: 't-old', action: 'remove' }],
    ])
    const moved = await call('move_files', {
      matching,
      expected_total: 230,
      folder: 'Work',
    })
    expect(moved.structured).toEqual({ moved: 230, folder: 'Work' })
    expect(mocks.move).toHaveBeenCalledExactlyOnceWith('owner', {
      fileIds,
      folderId: 'f-work',
    })
  })

  it('says which tags were changed when a later one is refused', async () => {
    mocks.library = files(150)
    mocks.changeTags
      .mockResolvedValueOnce(150)
      .mockRejectedValue(new HttpError(409, 'Try again.'))
    const change = { matching, expected_total: 150, add: ['New'] }
    expect(
      await refused(call('tag_files', { ...change, remove: ['Old'] }))
    ).toContain('Already done in this call: added "New".')
    expect(await refused(call('tag_files', change))).toContain(
      'No file was changed.'
    )
  })

  it.each([
    ['delete_files', {}, mocks.remove],
    ['set_file_sharing', { visibility: 'private' }, mocks.settings],
    ['set_file_expiry', { expires_at: null }, mocks.cancel],
  ] as const)(
    '%s leaves a file that no longer matches when its turn comes',
    async (name, rest, service) => {
      mocks.matches.mockImplementation((id: string) => id !== 'f2')
      const { structured } = await call(name, {
        matching,
        expected_total: 3,
        ...rest,
      })
      expect(structured.matched).toEqual({
        ok: 2,
        failed: 1,
        failures: [
          {
            id: 'f2',
            name: '2.png',
            ok: false,
            error: 'It no longer matched the filters when its turn came.',
          },
        ],
      })
      expect(service.mock.calls.map(([, id]) => id)).toEqual(['f1', 'f3'])
      // By the filters of the call, and only the files it named by them.
      expect(JSON.stringify(mocks.matches.mock.calls[0][1])).toContain('log')
      mocks.matches.mockClear()
      await call(name, { files: ['f1'], ...rest })
      expect(mocks.matches).not.toHaveBeenCalled()
    }
  )

  it('answers how many it changed, and the first failures with their reasons', async () => {
    mocks.library = files(30)
    mocks.remove.mockImplementation(async (_as, id: string) => {
      if (Number(id.slice(1)) > 5) throw new HttpError(409, `${id} is in use.`)
    })
    const { structured, audit } = await call('delete_files', {
      matching,
      expected_total: 30,
    })
    expect(structured.matched).toMatchObject({ ok: 5, failed: 25 })
    const { failures } = structured.matched as { failures: unknown[] }
    expect(failures).toHaveLength(20)
    expect(failures[0]).toEqual({
      id: 'f6',
      name: '6.png',
      ok: false,
      error: 'f6 is in use.',
    })
    expect(audit).toMatchObject({ targetType: 'file', targetName: '30 files' })
  })

  it('is a failed call when no file could be changed', async () => {
    mocks.remove.mockRejectedValue(new HttpError(409, 'In use.'))
    expect(
      await refused(call('delete_files', { matching, expected_total: 3 }))
    ).toContain('No file was deleted. f1, f2, f3: In use.')
  })

  describe('that runs out of time', () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'], now: 0 })
      mocks.library = files(10)
    })
    /** Each change takes this long. */
    const taking = (seconds: number, answer: () => unknown) => async () => {
      vi.setSystemTime(Date.now() + seconds * 1000)
      return answer()
    }

    it('stops, and says how many files are left', async () => {
      mocks.remove.mockImplementation(taking(10, () => undefined))
      const { structured } = await call('delete_files', {
        matching,
        expected_total: 10,
      })
      expect(structured).toEqual({ matched: { ok: 5, not_reached: 5 } })
      expect(mocks.remove).toHaveBeenCalledTimes(5)
    })

    it('is a failed call when it changed none of them until then', async () => {
      const slow = taking(20, () => {
        throw new HttpError(503, 'The database is busy.')
      })
      mocks.remove.mockImplementation(slow)
      mocks.schedule.mockImplementation(slow)
      const change = { matching, expected_total: 10 }
      expect(await refused(call('delete_files', change))).toContain(
        'No file was deleted. f1, f2, f3: The database is busy.'
      )
      expect(
        await refused(
          call(
            'set_file_expiry',
            {
              ...change,
              expires_at: '2030-01-01T00:00:00Z',
              action: 'delete',
            },
            {
              scopes: ['files:organize', 'files:delete'],
              permissions: DEFAULT_PERMISSIONS,
            }
          )
        )
      ).toContain('No expiry was scheduled.')
    })
  })
})

describe("filters on another account's files", () => {
  it.each(['set_file_sharing', 'delete_files'] as const)(
    '%s takes none: a moderator names files by ID',
    async (name) => {
      mocks.account.mockResolvedValue({ id: 'sam', name: 'Sam' })
      const rest = name === 'delete_files' ? {} : { visibility: 'private' }
      expect(
        await refused(
          call(
            name,
            { matching: { query: 'log' }, expected_total: 3, ...rest },
            { account: 'Sam' }
          )
        )
      ).toContain('name the files by ID')
      expect(mocks.counted).not.toHaveBeenCalled()
      nothingChanged()
    }
  )

  it('narrow a listing only by what a moderator sees, and refuse the rest by name', () => {
    expect(
      accountListing(
        { query: 'log', type: ' Image/ ', visibility: 'private' },
        'search_files'
      )
    ).toEqual({ search: 'log', type: 'image/', visibility: 'private' })
    expect(accountListing({ type: 'application/pdf' }, 'search_files')).toEqual(
      { search: '', type: 'application/pdf', visibility: '' }
    )
    // Not a type, and not every type either.
    expect(accountListing({ type: ' / ' }, 'search_files')).toMatchObject({
      type: '/',
    })
    for (const filter of [
      { folder: 'Work' },
      { subfolders: true },
      { tag: 'Old' },
      { without_tag: 'Old' },
      { uploaded_after: '2026-01-01' },
      { uploaded_before: '2026-01-01' },
      { uploaded_by: 'agent' as const },
      { sort: 'oldest' },
    ])
      expect(() => accountListing(filter, 'search_files')).toThrow(
        `\`${Object.keys(filter)[0]}\``
      )
    expect(() =>
      accountListing({ visibility: 'password' }, 'search_files')
    ).toThrow(/"public" or "private"/)
  })
})
