import type { Prisma } from '@prisma/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { prisma } from '@/lib/database/prisma'
import { hashApiToken } from '@/lib/integrations/tokens'
import type { AgentPrincipal } from '@/lib/mcp/auth'
import { ToolError } from '@/lib/mcp/tool'
import {
  DOWNLOAD_MINUTES,
  EXPORT_HOLD_HOURS,
  EXPORT_MINUTES,
  HOLD_HOURS,
  MAX_DOWNLOAD_LINKS,
  MAX_DOWNLOAD_SETS,
  MAX_EXPORT_URLS,
  MAX_SECRET_URLS,
  MAX_UPLOAD_FILES,
  MAX_UPLOAD_URLS,
  START_MINUTES,
  TRANSFER_PATH,
  TransferLimitError,
  claimExport,
  createDownloadSetUrl,
  createDownloadUrl,
  createEntryUrl,
  createExportUrl,
  createSecretUrl,
  createUploadUrl,
  deleteExpiredTransfers,
  endExport,
  entryOf,
  findTransfer,
  keepTransfer,
  modeOf,
  recordUpload,
  releaseExport,
  secretTool,
  setOf,
  startUpload,
  storedUpload,
  takeSecret,
  takeUpload,
  uploadOf,
} from '@/lib/mcp/transfer'
import { startTransferCleanupWorker } from '@/lib/mcp/worker'

type Row = {
  id: string
  secretHash: string
  userId: string
  credential: string
  kind: string
  fileId: string | null
  options: unknown
  expiresAt: Date
  claimedAt: Date | null
  filesLeft: number
  createdAt: Date
}
/** What one key of an upload URL became; no file while it is arriving. */
type Upload = { transferId: string; key: string; fileId: string | null }
type Where = {
  id?: string
  secretHash?: string
  userId?: string
  credential?: string
  /** One kind, or any of several that are counted together. */
  kind?: string | { in: string[] }
  claimedAt?: Date | null
  expiresAt?: { lte?: Date; gt?: Date; lt?: Date }
  filesLeft?: { gt: number }
}

const table = vi.hoisted(() => ({
  rows: [] as Row[],
  uploads: [] as Upload[],
  files: [] as Array<{ id: string; userId: string }>,
  calls: [] as string[],
  failing: false,
  warn: vi.fn(),
  signedIn: vi.fn(async (_tx: unknown, _principal: unknown) => {}),
}))

/** The few queries the transfer module makes, answered from memory. */
const agentTransfer = vi.hoisted(() => {
  const matches = (row: Row, where: Where) =>
    (where.id === undefined || row.id === where.id) &&
    (where.secretHash === undefined || row.secretHash === where.secretHash) &&
    (where.userId === undefined || row.userId === where.userId) &&
    (where.credential === undefined || row.credential === where.credential) &&
    (where.kind === undefined ||
      (typeof where.kind === 'string'
        ? row.kind === where.kind
        : where.kind.in.includes(row.kind))) &&
    (!('claimedAt' in where) ||
      (where.claimedAt === null
        ? row.claimedAt === null
        : where.claimedAt instanceof Date &&
          row.claimedAt !== null &&
          row.claimedAt.getTime() === where.claimedAt.getTime())) &&
    (where.expiresAt?.lte === undefined ||
      row.expiresAt <= where.expiresAt.lte) &&
    (where.expiresAt?.gt === undefined || row.expiresAt > where.expiresAt.gt) &&
    (where.expiresAt?.lt === undefined || row.expiresAt < where.expiresAt.lt) &&
    (where.filesLeft === undefined || row.filesLeft > where.filesLeft.gt)
  const query = <T>(name: string, run: () => T) => {
    table.calls.push(name)
    if (table.failing) throw new Error('Database unavailable')
    return run()
  }
  return {
    deleteMany: async ({ where }: { where: Where }) =>
      query('deleteMany', () => {
        const kept = table.rows.filter((row) => !matches(row, where))
        const count = table.rows.length - kept.length
        table.rows = kept
        return { count }
      }),
    count: async ({ where }: { where: Where }) =>
      query(
        'count',
        () => table.rows.filter((row) => matches(row, where)).length
      ),
    create: async ({ data }: { data: Partial<Row> }) =>
      query('create', () => {
        const row = {
          id: `transfer-${table.rows.length + 1}-${Math.random()}`,
          fileId: null,
          options: null,
          claimedAt: null,
          filesLeft: 1,
          createdAt: new Date(),
          ...data,
        } as Row
        table.rows.push(row)
        return row
      }),
    findUnique: async ({ where }: { where: Where }) =>
      query(
        'findUnique',
        () => table.rows.find((row) => matches(row, where)) ?? null
      ),
    updateMany: async ({ where, data }: { where: Where; data: Partial<Row> }) =>
      query('updateMany', () => {
        const found = table.rows.filter((row) => matches(row, where))
        for (const row of found) Object.assign(row, data)
        return { count: found.length }
      }),
    update: async ({
      where,
      data,
    }: {
      where: Where
      data: { filesLeft: { decrement: number } }
    }) =>
      query('update', () => {
        const row = table.rows.find((candidate) => matches(candidate, where))
        if (!row) throw new Error('No such row')
        row.filesLeft -= data.filesLeft.decrement
        return row
      }),
  }
})
/** The keys of the upload URLs and the files they became. */
const uploads = vi.hoisted(() => {
  type Key = { transferId_key: { transferId: string; key: string } }
  const find = ({ transferId_key: { transferId, key } }: Key) =>
    table.uploads.find(
      (upload) => upload.transferId === transferId && upload.key === key
    )
  /** The files of a URL still arriving under other keys. */
  type Others = {
    transferId: string
    fileId: null
    key: { not?: string; in?: string[] }
  }
  const among = (upload: Upload, where: Others) =>
    upload.transferId === where.transferId &&
    upload.fileId === where.fileId &&
    upload.key !== where.key.not &&
    (where.key.in?.includes(upload.key) ?? true)
  return {
    agentUpload: {
      findUnique: async ({ where }: { where: Key }) => find(where) ?? null,
      count: async ({ where }: { where: Others }) =>
        table.uploads.filter((upload) => among(upload, where)).length,
      findMany: async ({ where }: { where: Others }) =>
        table.uploads.filter((upload) => among(upload, where)),
      deleteMany: async ({ where }: { where: Others }) => {
        table.uploads = table.uploads.filter((upload) => !among(upload, where))
      },
      upsert: async ({
        where,
        create,
        update,
      }: {
        where: Key
        create: Omit<Upload, 'fileId'> & Partial<Upload>
        update: Partial<Upload>
      }) => {
        const upload = find(where)
        if (upload) return Object.assign(upload, update)
        table.uploads.push({ fileId: null, ...create })
      },
    },
    file: {
      findFirst: async ({ where }: { where: { id: string; userId: string } }) =>
        table.files.find(
          (file) => file.id === where.id && file.userId === where.userId
        ) ?? null,
    },
  }
})
vi.mock('@/lib/database/prisma', () => {
  // The row lock of an account, as PostgreSQL holds it: whoever asks next
  // waits until the transaction holding it ends.
  const held = new Map<string, Promise<void>>()
  return {
    prisma: {
      agentTransfer,
      ...uploads,
      // The periodic sweep, answered from memory: expired rows in id order,
      // up to the batch it asks for. Nobody holds a row here, so it passes
      // over none; PostgreSQL answers for that in the database suite.
      $executeRaw: async (
        statement: TemplateStringsArray,
        now: Date,
        batch: number
      ) => {
        // Only transfer URLs are kept here; the sign-in sweep that runs
        // after this one finds no tables of its own, as before.
        if (!statement.join('?').includes('DELETE FROM "AgentTransfer"'))
          throw new Error('No such table here')
        table.calls.push('sweep')
        if (table.failing) throw new Error('Database unavailable')
        const gone = table.rows
          .filter((row) => row.expiresAt <= now)
          .sort((left, right) => left.id.localeCompare(right.id))
          .slice(0, batch)
        table.rows = table.rows.filter((row) => !gone.includes(row))
        return gone.length
      },
      $transaction: async (run: (tx: unknown) => Promise<unknown>) => {
        let release = () => {}
        const tx = {
          agentTransfer,
          $queryRaw: async (_query: unknown, userId: string) => {
            table.calls.push(`lock ${userId}`)
            const before = held.get(userId) ?? Promise.resolve()
            held.set(
              userId,
              new Promise<void>((resolve) => {
                release = resolve
              })
            )
            await before
            return []
          },
        }
        try {
          return await run(tx)
        } finally {
          release()
        }
      },
    },
  }
})
vi.mock('@/lib/logger', () => ({ createLogger: () => ({ warn: table.warn }) }))
vi.mock('@/lib/mcp/publish-check', () => ({ stillSignedIn: table.signedIn }))

const ORIGIN = 'https://flare.test'
const NOW = new Date('2026-11-21T12:00:00.000Z')
const minutes = (count: number) => new Date(NOW.getTime() + count * 60_000)

const principal = (
  credentialKey = 'token:token-1',
  userId = 'owner'
): AgentPrincipal => ({ user: { id: userId }, credentialKey }) as AgentPrincipal

const secretOf = (url: string) => url.slice(url.lastIndexOf('/') + 1)

/** A row put straight in the table, as an earlier call would have left it. */
function seed(overrides: Partial<Row> = {}): Row {
  const row: Row = {
    id: `seed-${table.rows.length + 1}`,
    secretHash: `hash-${table.rows.length + 1}`,
    userId: 'owner',
    credential: 'token:token-1',
    kind: 'download',
    fileId: 'file-1',
    options: null,
    expiresAt: minutes(5),
    claimedAt: null,
    filesLeft: 1,
    createdAt: NOW,
    ...overrides,
  }
  table.rows.push(row)
  return row
}
/** As many waiting URLs of a kind as a credential may have, or `fewer`. */
function fill(kind: string, limit: number, overrides: Partial<Row> = {}) {
  for (let index = 0; index < limit; index++)
    seed({ kind, fileId: null, ...overrides })
}
const waiting = (kind: string) =>
  table.rows.filter((row) => row.kind === kind).length

const SECRET = {
  content: 'flr_a-new-token',
  contentType: 'text/plain',
  filename: 'flare-token.txt',
}
/** A secret's URL, made in a transaction of its own. */
const secretUrl = () =>
  prisma.$transaction((within) =>
    createSecretUrl(
      within,
      principal(),
      ORIGIN,
      'save_api_token',
      SECRET,
      'token-2'
    )
  )

/**
 * A transaction as an upload has it. The row it locks by ID is read as it is
 * at that moment; waiting for one that is held is PostgreSQL's part, and the
 * database suite's to show.
 */
const tx = {
  agentTransfer,
  ...uploads,
  $queryRaw: async (statement: TemplateStringsArray, id: string) => {
    const query = statement.join('?')
    if (!/FROM "AgentTransfer"\s+WHERE "id" = \? FOR UPDATE/.test(query))
      throw new Error(`Unexpected query: ${query}`)
    table.calls.push(`hold ${id}`)
    return table.rows
      .filter((row) => row.id === id)
      .map(({ filesLeft }) => ({ filesLeft }))
  },
} as unknown as Prisma.TransactionClient

beforeEach(() => {
  // What a waiting secret is encrypted with.
  vi.stubEnv('NEXTAUTH_SECRET', 'a-test-secret-of-at-least-32-characters')
  vi.useFakeTimers()
  vi.setSystemTime(NOW)
  table.rows = []
  table.uploads = []
  table.files = []
  table.calls = []
  table.failing = false
  table.warn.mockClear()
  table.signedIn.mockClear()
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

describe('making a transfer URL', () => {
  it('answers a URL whose secret is stored only as a digest', async () => {
    const { url, expires_at } = await createDownloadUrl(
      principal(),
      ORIGIN,
      'file-9'
    )
    const secret = secretOf(url)
    expect(url).toBe(`${ORIGIN}${TRANSFER_PATH}/${secret}`)
    expect(secret).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(table.rows).toHaveLength(1)
    const [row] = table.rows
    expect(row).toMatchObject({
      userId: 'owner',
      credential: 'token:token-1',
      kind: 'download',
      fileId: 'file-9',
      options: null,
      claimedAt: null,
      secretHash: hashApiToken(secret),
    })
    expect(JSON.stringify(row)).not.toContain(secret)
    expect(row.expiresAt).toEqual(minutes(DOWNLOAD_MINUTES))
    expect(expires_at).toBe(minutes(DOWNLOAD_MINUTES).toISOString())
    expect(DOWNLOAD_MINUTES).toBe(10)
  })

  it('gives every URL its own secret', async () => {
    const first = await createDownloadUrl(principal(), ORIGIN, 'file-9')
    const second = await createDownloadUrl(principal(), ORIGIN, 'file-9')
    expect(secretOf(first.url)).not.toBe(secretOf(second.url))
    expect(table.rows).toHaveLength(2)
  })

  it('keeps what an upload URL fixed, and waits 15 minutes for its first file', async () => {
    const upload = {
      filename: 'report.pdf',
      options: { visibility: 'PRIVATE' as const, folderId: 'folder-1' },
      passwordHash: '$2b$10$hash',
    }
    const { url, expires_at } = await createUploadUrl(
      principal(),
      ORIGIN,
      upload
    )
    const [row] = table.rows
    expect(row).toMatchObject({
      kind: 'upload',
      fileId: null,
      filesLeft: 1,
      options: upload,
      secretHash: hashApiToken(secretOf(url)),
    })
    expect(expires_at).toBe(minutes(START_MINUTES).toISOString())
    expect(START_MINUTES).toBe(15)
    expect(uploadOf(row as never)).toEqual(upload)
  })

  it('counts down from the number of files an upload URL was made for', async () => {
    const upload = { files: 40, keepFolders: true, options: {} }
    await createUploadUrl(principal(), ORIGIN, upload)
    expect(table.rows[0]).toMatchObject({ filesLeft: 40, options: upload })
  })

  it('reads a row without options as an upload with none', () => {
    expect(uploadOf({ options: null } as never)).toEqual({ options: {} })
  })

  it('stops at the number of download links one credential may have waiting', async () => {
    expect(MAX_DOWNLOAD_LINKS).toBe(200)
    fill('download', MAX_DOWNLOAD_LINKS)
    const refusal = await createDownloadUrl(principal(), ORIGIN, 'file-9').then(
      () => null,
      (error: unknown) => error
    )
    expect(refusal).toBeInstanceOf(TransferLimitError)
    // A refusal worded for the agent, like every other tool error.
    expect(refusal).toBeInstanceOf(ToolError)
    expect(refusal).toMatchObject({
      name: 'TransferLimitError',
      outcome: 'failure',
      message:
        'This connection already has 200 download links waiting. Wait up to 10 minutes for them to expire, or get many files through one URL with create_download_url.',
    })
    expect(table.rows).toHaveLength(MAX_DOWNLOAD_LINKS)
    expect(table.calls).not.toContain('create')
  })

  it('stops at the number of upload URLs one credential may have waiting', async () => {
    expect(MAX_UPLOAD_URLS).toBe(50)
    expect(MAX_UPLOAD_FILES).toBe(10_000)
    fill('upload', MAX_UPLOAD_URLS)
    await expect(
      createUploadUrl(principal(), ORIGIN, { options: {} })
    ).rejects.toThrow(new TransferLimitError('upload'))
    await expect(
      createUploadUrl(principal(), ORIGIN, { options: {} })
    ).rejects.toThrow(
      'This connection already has 50 upload URLs waiting. Use them, or wait: one that was never used expires 15 minutes after it was made, and one that was 24 hours after its last use. One URL can take up to 10000 files: set `files`.'
    )
    expect(table.rows).toHaveLength(MAX_UPLOAD_URLS)
    expect(table.calls).not.toContain('create')
  })

  it('stops counting an upload URL once it has taken all its files', async () => {
    fill('upload', MAX_UPLOAD_URLS - 1)
    const last = seed({ kind: 'upload', fileId: null, filesLeft: 1 })
    await expect(
      createUploadUrl(principal(), ORIGIN, { options: {} })
    ).rejects.toThrow(TransferLimitError)
    // The row stays, to answer for the file it took, and gives up its place.
    last.filesLeft = 0
    await createUploadUrl(principal(), ORIGIN, { options: {} })
    expect(table.rows).toContain(last)
    expect(waiting('upload')).toBe(MAX_UPLOAD_URLS + 1)
  })

  const kinds: Array<[string, number, () => Promise<unknown>]> = [
    [
      'download',
      MAX_DOWNLOAD_LINKS,
      () => createDownloadUrl(principal(), ORIGIN, 'file-9'),
    ],
    [
      'download-set',
      MAX_DOWNLOAD_SETS,
      () => createDownloadSetUrl(principal(), ORIGIN, { ids: ['file-9'] }),
    ],
    [
      'upload',
      MAX_UPLOAD_URLS,
      () => createUploadUrl(principal(), ORIGIN, { options: {} }),
    ],
    ['export', MAX_EXPORT_URLS, () => createExportUrl(principal(), ORIGIN)],
    ['secret', MAX_SECRET_URLS, () => secretUrl()],
  ]
  it.each(kinds)(
    'counts %s URLs apart from every other kind',
    async (kind, limit, create) => {
      // Every other kind is full, and this one still gives out all of its own.
      for (const [other, most] of kinds) if (other !== kind) fill(other, most)
      for (let index = 0; index < limit; index++) await create()
      expect(waiting(kind)).toBe(limit)
      await expect(create()).rejects.toThrow(
        new RegExp(`^This connection already has ${limit} .+ waiting`)
      )
      expect(waiting(kind)).toBe(limit)
    }
  )

  it('counts each credential and each account on its own', async () => {
    fill('download', MAX_DOWNLOAD_LINKS)
    // Another token of the same account, and the same token ID elsewhere.
    await createDownloadUrl(principal('token:token-2'), ORIGIN, 'file-9')
    await createDownloadUrl(
      principal('token:token-1', 'someone-else'),
      ORIGIN,
      'file-9'
    )
    expect(table.rows).toHaveLength(MAX_DOWNLOAD_LINKS + 2)
  })

  it('clears the expired URLs of its credential before it counts', async () => {
    for (let index = 0; index < MAX_DOWNLOAD_LINKS; index++)
      seed({ expiresAt: index % 2 ? minutes(-1) : NOW })
    const foreign = seed({
      credential: 'token:token-2',
      expiresAt: minutes(-9),
    })
    const live = seed({ expiresAt: minutes(1) })
    await createDownloadUrl(principal(), ORIGIN, 'file-9')
    // Only this credential's expired rows went; the sweep takes the others.
    expect(table.rows).toHaveLength(3)
    expect(table.rows).toContain(foreign)
    expect(table.rows).toContain(live)
    expect(table.calls).toEqual(['lock owner', 'deleteMany', 'count', 'create'])
  })

  it('counts and adds under the lock of its account, so calls arriving together cannot pass the limit', async () => {
    fill('download', MAX_DOWNLOAD_LINKS - 1)
    const results = await Promise.allSettled([
      createDownloadUrl(principal(), ORIGIN, 'file-9'),
      createDownloadUrl(principal(), ORIGIN, 'file-9'),
      createDownloadUrl(principal(), ORIGIN, 'file-9'),
    ])
    expect(results.map(({ status }) => status).sort()).toEqual([
      'fulfilled',
      'rejected',
      'rejected',
    ])
    expect(table.rows).toHaveLength(MAX_DOWNLOAD_LINKS)
    expect(table.calls.filter((call) => call === 'lock owner')).toHaveLength(3)
  })

  it('lets an upload URL through beside downloads that arrive together at their limit', async () => {
    fill('download', MAX_DOWNLOAD_LINKS - 1)
    const results = await Promise.allSettled([
      createDownloadUrl(principal(), ORIGIN, 'file-9'),
      createDownloadUrl(principal(), ORIGIN, 'file-9'),
      createUploadUrl(principal(), ORIGIN, { options: {} }),
    ])
    expect(results.map(({ status }) => status)).toEqual([
      'fulfilled',
      'rejected',
      'fulfilled',
    ])
    expect(waiting('download')).toBe(MAX_DOWNLOAD_LINKS)
    expect(waiting('upload')).toBe(1)
  })

  it('makes room again once waiting URLs expire', async () => {
    fill('download', MAX_DOWNLOAD_LINKS, { expiresAt: minutes(5) })
    await expect(
      createDownloadUrl(principal(), ORIGIN, 'file-9')
    ).rejects.toThrow(ToolError)
    vi.setSystemTime(minutes(5))
    await createDownloadUrl(principal(), ORIGIN, 'file-9')
    expect(table.rows).toHaveLength(1)
  })
})

describe('finding a transfer', () => {
  it('finds an unexpired transfer of the kind asked for', async () => {
    const { url } = await createDownloadUrl(principal(), ORIGIN, 'file-9')
    const found = await findTransfer(secretOf(url), 'download')
    expect(found).toBe(table.rows[0])
  })

  it.each([
    [''],
    ['short'],
    ['a'.repeat(42)],
    ['a'.repeat(44)],
    [`${'a'.repeat(42)}/`],
    [`${'a'.repeat(42)}.`],
    [`${'a'.repeat(42)}%`],
    [`${'a'.repeat(42)} `],
    ['../../../../etc/passwd/aaaaaaaaaaaaaaaaaaaaaaa'],
  ])('refuses %j without looking it up', async (secret) => {
    expect(await findTransfer(secret, 'download')).toBeNull()
    expect(await findTransfer(secret, 'upload')).toBeNull()
    expect(table.calls).toEqual([])
  })

  it('finds nothing for a secret nobody was given', async () => {
    await createDownloadUrl(principal(), ORIGIN, 'file-9')
    expect(await findTransfer('b'.repeat(43), 'download')).toBeNull()
    // The digest of a secret is not a secret that opens anything.
    expect(await findTransfer(table.rows[0].secretHash, 'download')).toBeNull()
  })

  it('keeps downloads and uploads apart', async () => {
    const download = await createDownloadUrl(principal(), ORIGIN, 'file-9')
    const upload = await createUploadUrl(principal(), ORIGIN, { options: {} })
    expect(await findTransfer(secretOf(download.url), 'upload')).toBeNull()
    expect(await findTransfer(secretOf(upload.url), 'download')).toBeNull()
    expect(await findTransfer(secretOf(upload.url), 'upload')).not.toBeNull()
  })

  it('stops finding a transfer the moment it expires', async () => {
    const { url } = await createDownloadUrl(principal(), ORIGIN, 'file-9')
    vi.setSystemTime(minutes(DOWNLOAD_MINUTES).getTime() - 1)
    expect(await findTransfer(secretOf(url), 'download')).not.toBeNull()
    vi.setSystemTime(minutes(DOWNLOAD_MINUTES))
    expect(await findTransfer(secretOf(url), 'download')).toBeNull()
  })

  it('finds a download again and again until then', async () => {
    const { url } = await createDownloadUrl(principal(), ORIGIN, 'file-9')
    for (let attempt = 0; attempt < 3; attempt++)
      expect(await findTransfer(secretOf(url), 'download')).not.toBeNull()
    expect(table.rows[0].claimedAt).toBeNull()
  })
})

describe('a credential that ends while a URL is made', () => {
  const makers: [string, () => Promise<unknown>][] = [
    ['one file', () => createDownloadUrl(principal(), ORIGIN, 'file-9')],
    [
      'an entry of an archive',
      () => createEntryUrl(principal(), ORIGIN, 'file-9', { position: 1 }),
    ],
    [
      'several files',
      () => createDownloadSetUrl(principal(), ORIGIN, { ids: ['file-9'] }),
    ],
    ['uploads', () => createUploadUrl(principal(), ORIGIN, { options: {} })],
    ['an export', () => createExportUrl(principal(), ORIGIN)],
    ['a secret', () => secretUrl()],
  ]

  it.each(makers)(
    'is asked about under the lock of the account, for %s',
    async (_what, make) => {
      const old = seed({ expiresAt: minutes(-1) })
      table.signedIn.mockImplementationOnce(async (_tx, asked) => {
        table.calls.push('still signed in')
        expect(asked).toMatchObject({ credentialKey: 'token:token-1' })
        throw new ToolError('This connection was disconnected', 'denied')
      })
      await expect(make()).rejects.toThrow('This connection was disconnected')
      expect(table.calls).toEqual(['lock owner', 'still signed in'])
      expect(table.rows).toEqual([old])
    }
  )
})

describe('counting files against an upload URL', () => {
  const upload = (overrides: Partial<Row> = {}) =>
    seed({ kind: 'upload', fileId: null, ...overrides })
  /** Publish one file through a URL, as an upload's transaction does. */
  async function publish(row: Row, key: string | undefined, id: string) {
    const count = await takeUpload(tx, row, key)
    if (!count.taken) return count
    table.files.push({ id, userId: row.userId })
    await recordUpload(tx, row.id, key, id)
    return count
  }

  /** Start a file under a key; no upload has ended unless `ended` says so. */
  const start = (
    row: Row,
    key: string,
    ended: (key: string) => Promise<boolean> = async () => false
  ) => startUpload(tx, row, key, ended)

  it('takes as many files as the URL was made for, and keeps the URL', async () => {
    const row = upload({ filesLeft: 2 })
    expect(await publish(row, 'a', 'file-a')).toEqual({ taken: true })
    expect(await publish(row, undefined, 'file-b')).toEqual({ taken: true })
    expect(row.filesLeft).toBe(0)
    expect(await publish(row, 'c', 'file-c')).toEqual({
      taken: false,
      reason: 'full',
    })
    expect(await publish(row, undefined, 'file-d')).toEqual({
      taken: false,
      reason: 'full',
    })
    expect(row.filesLeft).toBe(0)
    expect(table.rows).toEqual([row])
    // Only a file its sender named is remembered.
    expect(table.uploads).toEqual([
      { transferId: row.id, key: 'a', fileId: 'file-a' },
    ])
  })

  it('holds the row of the URL before it reads anything else', async () => {
    const row = upload()
    await start(row, 'a')
    expect(table.calls).toEqual([`hold ${row.id}`])
    await takeUpload(tx, row, 'a')
    expect(table.calls).toEqual([`hold ${row.id}`, `hold ${row.id}`, 'update'])
  })

  it('says a URL is gone when its row is', async () => {
    const row = upload()
    table.rows = []
    expect(await takeUpload(tx, row, 'a')).toEqual({
      taken: false,
      reason: 'gone',
    })
    expect(await start(row, 'a')).toBe(false)
    expect(table.uploads).toEqual([])
  })

  it('answers a key it stored with that file, even when the URL is used up', async () => {
    const row = upload({ filesLeft: 1 })
    await publish(row, 'a', 'file-a')
    const again = { taken: false, stored: { id: 'file-a', userId: 'owner' } }
    expect(await takeUpload(tx, row, 'a')).toEqual(again)
    expect(await storedUpload(row, 'a')).toEqual(again.stored)
    expect(row.filesLeft).toBe(0)
    // Another URL knows nothing of it.
    const other = upload({ filesLeft: 1 })
    expect(await storedUpload(other, 'a')).toBeNull()
    expect(await takeUpload(tx, other, 'a')).toEqual({ taken: true })
  })

  it('takes a file again when the one it stored was deleted, and remembers the new one', async () => {
    const row = upload({ filesLeft: 2 })
    await publish(row, 'a', 'file-a')
    table.files = []
    expect(await storedUpload(row, 'a')).toBeNull()
    expect(await publish(row, 'a', 'file-b')).toEqual({ taken: true })
    expect(row.filesLeft).toBe(0)
    expect(table.uploads).toEqual([
      { transferId: row.id, key: 'a', fileId: 'file-b' },
    ])
  })

  it("never answers with another account's file", async () => {
    const row = upload()
    await publish(row, 'a', 'file-a')
    table.files = [{ id: 'file-a', userId: 'someone-else' }]
    expect(await storedUpload(row, 'a')).toBeNull()
  })

  it('looks nothing up for a file without a key, or one still arriving', async () => {
    const row = upload()
    expect(await storedUpload(row, undefined)).toBeNull()
    expect(await start(row, 'a')).toBe(true)
    expect(await storedUpload(row, 'a')).toBeNull()
    expect(await takeUpload(tx, row, 'a')).toEqual({ taken: true })
  })

  it('leaves at most twenty uploads unfinished on top of the files it still takes', async () => {
    const row = upload({ filesLeft: 2 })
    const other = upload({ filesLeft: 2 })
    for (let index = 0; index < 22; index++)
      expect(await start(row, `key-${index}`)).toBe(true)
    expect(await start(row, 'one-too-many')).toBe(false)
    expect(table.uploads).toHaveLength(22)
    // One of those it already has is no new one, and other URLs count apart.
    expect(await start(row, 'key-7')).toBe(true)
    expect(await start(other, 'key-0')).toBe(true)
    // Finishing one makes room only for as many as the URL still takes.
    await publish(row, 'key-7', 'file-7')
    expect(row.filesLeft).toBe(1)
    expect(await start(row, 'one-too-many')).toBe(false)
    await publish(row, 'key-8', 'file-8')
    expect(row.filesLeft).toBe(0)
    expect(await start(row, 'one-too-many')).toBe(false)
  })

  it('gives the places of uploads that ended to new ones, once there are no more', async () => {
    const row = upload({ filesLeft: 2 })
    const other = upload({ filesLeft: 2 })
    await start(other, 'key-3')
    const refused = new Set(['key-3', 'key-9', 'key-14'])
    const ended = vi.fn(async (key: string) => refused.has(key))
    for (let index = 0; index < 22; index++)
      expect(await start(row, `key-${index}`, ended)).toBe(true)
    // Nothing is looked at while there is room.
    expect(ended).not.toHaveBeenCalled()
    expect(await start(row, 'later-1', ended)).toBe(true)
    expect(ended).toHaveBeenCalledTimes(22)
    const left = table.uploads.filter(({ transferId }) => transferId === row.id)
    expect(left).toHaveLength(20)
    expect(left.map(({ key }) => key)).not.toEqual(
      expect.arrayContaining([...refused])
    )
    // Another URL keeps its upload of the same key.
    expect(table.uploads).toContainEqual({
      transferId: other.id,
      key: 'key-3',
      fileId: null,
    })
    expect(await start(row, 'later-2', ended)).toBe(true)
    expect(await start(row, 'later-3', ended)).toBe(true)
    expect(await start(row, 'later-4', ended)).toBe(false)
  })

  it('keeps every upload when too few have ended to make room', async () => {
    const row = upload({ filesLeft: 2 })
    for (let index = 0; index < 22; index++) await start(row, `key-${index}`)
    row.filesLeft = 0
    const ended = async (key: string) => ['key-1', 'key-2'].includes(key)
    expect(await start(row, 'later', ended)).toBe(false)
    expect(table.uploads).toHaveLength(22)
  })

  it('answers a file that was stored since it was asked about, and starts only a deleted one over', async () => {
    const row = upload({ filesLeft: 2 })
    await publish(row, 'a', 'file-a')
    const noted = { transferId: row.id, key: 'a', fileId: 'file-a' }
    expect(await start(row, 'a')).toEqual(table.files[0])
    expect(table.uploads).toEqual([noted])
    table.files = []
    expect(await start(row, 'a')).toBe(true)
    expect(table.uploads).toEqual([{ ...noted, fileId: null }])
  })
})

describe('keeping a URL that is in use', () => {
  it('lasts a day from its last use, written at most once an hour', async () => {
    expect(HOLD_HOURS).toBe(24)
    const row = seed({ kind: 'upload', expiresAt: minutes(START_MINUTES) })
    await keepTransfer(row as never)
    expect(row.expiresAt).toEqual(minutes(HOLD_HOURS * 60))
    // A file in thousands of parts uses the URL thousands of times.
    vi.setSystemTime(minutes(59))
    await keepTransfer(row as never)
    expect(table.calls).toEqual(['updateMany'])
    expect(row.expiresAt).toEqual(minutes(HOLD_HOURS * 60))
    vi.setSystemTime(minutes(60))
    await keepTransfer(row as never)
    expect(table.calls).toEqual(['updateMany', 'updateMany'])
    expect(row.expiresAt).toEqual(minutes(HOLD_HOURS * 60 + 60))
  })

  it('does not bring back a URL that expired, or take time from one', async () => {
    const expired = seed({ kind: 'upload', expiresAt: NOW })
    await keepTransfer(expired as never)
    expect(expired.expiresAt).toEqual(NOW)
    // Another request kept it for longer after this one read it.
    const row = seed({ kind: 'upload', expiresAt: minutes(5) })
    const read = { ...row }
    row.expiresAt = minutes(HOLD_HOURS * 60 + 1)
    await keepTransfer(read as never)
    expect(row.expiresAt).toEqual(minutes(HOLD_HOURS * 60 + 1))
  })
})

describe('a URL that shows a secret once', () => {
  it('waits 15 minutes with the secret encrypted in its row', async () => {
    const { url, expires_at } = await secretUrl()
    const [row] = table.rows
    expect(row).toMatchObject({
      userId: 'owner',
      credential: 'token:token-1',
      kind: 'secret',
      fileId: null,
      secretHash: hashApiToken(secretOf(url)),
    })
    expect(expires_at).toBe(minutes(START_MINUTES).toISOString())
    expect(secretTool(row as never)).toBe('save_api_token')
    // It names the token it belongs to, and goes with it.
    expect(row.options).toEqual({
      tool: 'save_api_token',
      of: 'token-2',
      sealed: expect.any(String),
    })
    // Neither the secret nor what it is called can be read from the table.
    expect(JSON.stringify(row)).not.toContain(SECRET.content)
    expect(JSON.stringify(row)).not.toContain(SECRET.filename)
  })

  it('is made in the transaction that creates what it shows', async () => {
    await expect(
      createSecretUrl(
        {
          ...tx,
          $queryRaw: async () => [],
          agentTransfer: {
            ...agentTransfer,
            create: async () => {
              throw new Error('Not in this transaction')
            },
          },
        } as unknown as Prisma.TransactionClient,
        principal(),
        ORIGIN,
        'save_webhook',
        SECRET,
        'webhook-1'
      )
    ).rejects.toThrow('Not in this transaction')
    expect(table.rows).toEqual([])
  })

  it('gives the secret to one of two requests that arrive together, and to nobody later', async () => {
    const { url } = await secretUrl()
    const row = (await findTransfer(secretOf(url), 'secret'))!
    const taken = await Promise.all([takeSecret(row), takeSecret(row)])
    expect(taken.filter(Boolean)).toEqual([SECRET])
    expect(await takeSecret(row)).toBeNull()
    expect(table.rows).toEqual([])
    expect(await findTransfer(secretOf(url), 'secret')).toBeNull()
  })

  it('is not found as anything else', async () => {
    const { url } = await secretUrl()
    for (const kind of [
      'download',
      'download-set',
      'upload',
      'export',
    ] as const)
      expect(await findTransfer(secretOf(url), kind)).toBeNull()
  })
})

describe('a URL for several files', () => {
  it.each([
    ['files by ID', { ids: ['file-1', 'file-2'] }],
    [
      'what a search finds',
      {
        list: {
          query: 'search=invoice&sort=oldest',
          filters: { byAgent: true },
          type: 'image/',
          root: 'folder-1',
        },
        seen: ['file-7'],
      },
    ],
    ["a moderator's listing", { listing: { search: 'invoice' } }],
  ])('keeps %s for its first use', async (_what, set) => {
    const { url, expires_at } = await createDownloadSetUrl(
      principal(),
      ORIGIN,
      set as never
    )
    const [row] = table.rows
    expect(row).toMatchObject({ kind: 'download-set', options: { set } })
    expect(expires_at).toBe(minutes(START_MINUTES).toISOString())
    expect(setOf(row as never)).toEqual(set)
    expect(modeOf(row as never)).toEqual({ as: 'owner' })
    expect(await findTransfer(secretOf(url), 'download-set')).toBe(row)
    for (const kind of ['download', 'archive-entry', 'upload'] as const)
      expect(await findTransfer(secretOf(url), kind)).toBeNull()
  })

  it('records the account a moderator made it for, beside the files', async () => {
    await createDownloadSetUrl(
      principal('token:mod', 'moderator'),
      ORIGIN,
      { ids: ['file-1'] },
      'sam'
    )
    const [row] = table.rows
    expect(row).toMatchObject({ userId: 'moderator', credential: 'token:mod' })
    expect(row.options).toEqual({ set: { ids: ['file-1'] }, moderating: 'sam' })
    expect(modeOf(row as never)).toEqual({ as: 'moderator', accountId: 'sam' })
  })

  it.each([[null], [{}], [{ set: null }], [{ set: {} }], [{ options: {} }]])(
    'reads no files from a row that holds %j',
    (options) => {
      expect(setOf({ options } as never)).toBeNull()
    }
  )
})

describe('a link to one entry of an archive', () => {
  it('keeps the archive and the entry it was made for, for the ten minutes of a download', async () => {
    const { url, expires_at } = await createEntryUrl(
      principal(),
      ORIGIN,
      'file-9',
      { path: 'docs/readme.md' }
    )
    const [row] = table.rows
    expect(row).toMatchObject({
      userId: 'owner',
      credential: 'token:token-1',
      kind: 'archive-entry',
      fileId: 'file-9',
      options: { entry: { path: 'docs/readme.md' } },
      claimedAt: null,
      secretHash: hashApiToken(secretOf(url)),
    })
    expect(row.expiresAt).toEqual(minutes(DOWNLOAD_MINUTES))
    expect(expires_at).toBe(minutes(DOWNLOAD_MINUTES).toISOString())
    expect(entryOf(row as never)).toEqual({ path: 'docs/readme.md' })
  })

  it('keeps an entry named by its position in the listing', async () => {
    await createEntryUrl(principal(), ORIGIN, 'file-9', { position: 12 })
    expect(table.rows[0].options).toEqual({ entry: { position: 12 } })
    expect(entryOf(table.rows[0] as never)).toEqual({ position: 12 })
  })

  it.each([
    [{ path: '' }],
    [{ path: 'x'.repeat(4097) }],
    [{ position: -1 }],
    [{ position: 1.5 }],
    [{ position: 1_000_000_000 }],
    [{ path: 'a.txt', position: 1 }],
    [{ path: 'a.txt', inline: true }],
    [{}],
  ])('makes no link for the entry %j', async (entry) => {
    await expect(
      createEntryUrl(principal(), ORIGIN, 'file-9', entry as never)
    ).rejects.toThrow()
    expect(table.rows).toEqual([])
  })

  it.each([
    [null],
    [{}],
    [{ entry: null }],
    [{ entry: 'docs/readme.md' }],
    [{ entry: { path: '' } }],
    [{ entry: { position: '3' } }],
    [{ entry: { path: 'a.txt', position: 3 } }],
    // What an upload URL keeps is not an entry.
    [{ options: {}, filename: 'a.txt' }],
  ])('reads no entry back from a row that holds %j', (options) => {
    expect(entryOf({ options } as never)).toBeNull()
  })

  it('is found as an entry link, and as nothing else', async () => {
    const { url } = await createEntryUrl(principal(), ORIGIN, 'file-9', {
      path: 'a.txt',
    })
    const secret = secretOf(url)
    expect(await findTransfer(secret, 'archive-entry')).toBe(table.rows[0])
    for (const kind of ['download', 'upload', 'export'] as const)
      expect(await findTransfer(secret, kind)).toBeNull()
    // A request that serves several kinds finds it among them.
    expect(
      await findTransfer(secret, ['download', 'archive-entry', 'export'])
    ).toBe(table.rows[0])
    expect(await findTransfer(secret, ['download', 'export'])).toBeNull()
    expect(await findTransfer(secret, [])).toBeNull()
  })

  it('can be used again and again until it expires', async () => {
    const { url } = await createEntryUrl(principal(), ORIGIN, 'file-9', {
      path: 'a.txt',
    })
    for (let attempt = 0; attempt < 3; attempt++)
      expect(await findTransfer(secretOf(url), 'archive-entry')).not.toBeNull()
    expect(table.rows[0].claimedAt).toBeNull()
    vi.setSystemTime(minutes(DOWNLOAD_MINUTES))
    expect(await findTransfer(secretOf(url), 'archive-entry')).toBeNull()
  })

  it('counts with the download links of files, as one number', async () => {
    for (let index = 0; index < MAX_DOWNLOAD_LINKS / 2; index++) {
      await createDownloadUrl(principal(), ORIGIN, `file-${index}`)
      await createEntryUrl(principal(), ORIGIN, 'file-9', { position: index })
    }
    expect(table.rows).toHaveLength(MAX_DOWNLOAD_LINKS)
    // Both are download links to whoever holds them, and are refused alike.
    for (const refused of [
      createEntryUrl(principal(), ORIGIN, 'file-9', { path: 'a.txt' }),
      createDownloadUrl(principal(), ORIGIN, 'file-9'),
    ])
      await expect(refused).rejects.toThrow(
        /^This connection already has 200 download links waiting\. Wait up to 10 minutes for them to expire[.,]/
      )
    expect(table.rows).toHaveLength(MAX_DOWNLOAD_LINKS)
  })

  it('is refused by file links alone, and refuses a file link by those of its own', async () => {
    fill('download', MAX_DOWNLOAD_LINKS)
    await expect(
      createEntryUrl(principal(), ORIGIN, 'file-9', { path: 'a.txt' })
    ).rejects.toThrow(TransferLimitError)
    table.rows = []
    fill('archive-entry', MAX_DOWNLOAD_LINKS)
    await expect(
      createDownloadUrl(principal(), ORIGIN, 'file-9')
    ).rejects.toThrow(TransferLimitError)
  })

  it('leaves upload URLs and export URLs their own counts', async () => {
    fill('archive-entry', MAX_DOWNLOAD_LINKS)
    await createUploadUrl(principal(), ORIGIN, { options: {} })
    await createExportUrl(principal(), ORIGIN)
    // And neither of those takes a place among the download links.
    table.rows = []
    fill('upload', MAX_DOWNLOAD_LINKS)
    fill('export', MAX_DOWNLOAD_LINKS)
    await createEntryUrl(principal(), ORIGIN, 'file-9', { path: 'a.txt' })
    await createDownloadUrl(principal(), ORIGIN, 'file-9')
  })

  it('counts under the lock of its account, beside file links that arrive with it', async () => {
    fill('download', MAX_DOWNLOAD_LINKS - 1)
    const results = await Promise.allSettled([
      createEntryUrl(principal(), ORIGIN, 'file-9', { path: 'a.txt' }),
      createDownloadUrl(principal(), ORIGIN, 'file-9'),
      createEntryUrl(principal(), ORIGIN, 'file-9', { position: 2 }),
    ])
    expect(results.map(({ status }) => status)).toEqual([
      'fulfilled',
      'rejected',
      'rejected',
    ])
    expect(table.rows).toHaveLength(MAX_DOWNLOAD_LINKS)
  })
})

describe('a link made in moderator mode', () => {
  it('records that it was, and for which account, on a file link', async () => {
    await createDownloadUrl(
      principal('token:mod', 'moderator'),
      ORIGIN,
      'file-9',
      'sam'
    )
    const [row] = table.rows
    // The row belongs to the moderator and the moderator's credential.
    expect(row).toMatchObject({
      userId: 'moderator',
      credential: 'token:mod',
      kind: 'download',
      fileId: 'file-9',
      options: { moderating: 'sam' },
    })
    expect(modeOf(row as never)).toEqual({ as: 'moderator', accountId: 'sam' })
  })

  it('records it beside the entry on an archive-entry link', async () => {
    await createEntryUrl(
      principal('token:mod', 'moderator'),
      ORIGIN,
      'file-9',
      { position: 3 },
      'sam'
    )
    const [row] = table.rows
    expect(row.options).toEqual({ entry: { position: 3 }, moderating: 'sam' })
    expect(entryOf(row as never)).toEqual({ position: 3 })
    expect(modeOf(row as never)).toEqual({ as: 'moderator', accountId: 'sam' })
  })

  it('leaves an owner link as it always was, and reads it as one', async () => {
    await createDownloadUrl(principal(), ORIGIN, 'file-1')
    await createEntryUrl(principal(), ORIGIN, 'file-2', { path: 'a.txt' })
    expect(table.rows.map((row) => row.options)).toEqual([
      null,
      { entry: { path: 'a.txt' } },
    ])
    for (const row of table.rows)
      expect(modeOf(row as never)).toEqual({ as: 'owner' })
  })

  it.each([
    [{ moderating: '' }],
    [{ moderating: null }],
    [{ moderating: 7 }],
    [{ moderating: ['sam'] }],
    [{ entry: { path: 'a.txt' }, moderating: { id: 'sam' } }],
  ])(
    'reads no mode from a row that holds %j, so nothing may use it',
    (options) => {
      expect(modeOf({ options } as never)).toBeNull()
    }
  )

  it("counts toward the moderator's own limit of download links, with its owner links", async () => {
    const moderator = principal('token:mod', 'moderator')
    for (let index = 0; index < MAX_DOWNLOAD_LINKS - 1; index++)
      await createDownloadUrl(moderator, ORIGIN, `file-${index}`)
    await createDownloadUrl(moderator, ORIGIN, 'file-sam', 'sam')
    await expect(
      createDownloadUrl(moderator, ORIGIN, 'file-more', 'sam')
    ).rejects.toBeInstanceOf(TransferLimitError)
    await expect(
      createEntryUrl(moderator, ORIGIN, 'file-more', { position: 0 }, 'sam')
    ).rejects.toBeInstanceOf(TransferLimitError)
    // The moderated account's own allowance is untouched.
    await createDownloadUrl(principal('token:sam', 'sam'), ORIGIN, 'file-sam')
    expect(table.rows).toHaveLength(MAX_DOWNLOAD_LINKS + 1)
  })
})

describe('an export URL', () => {
  it('fixes nothing but whose export it is, and waits 15 minutes for its download', async () => {
    const { url, expires_at } = await createExportUrl(principal(), ORIGIN)
    const [row] = table.rows
    expect(row).toMatchObject({
      userId: 'owner',
      credential: 'token:token-1',
      kind: 'export',
      fileId: null,
      options: null,
      claimedAt: null,
      secretHash: hashApiToken(secretOf(url)),
    })
    expect(url).toBe(`${ORIGIN}${TRANSFER_PATH}/${secretOf(url)}`)
    expect(expires_at).toBe(minutes(EXPORT_MINUTES).toISOString())
    expect(EXPORT_MINUTES).toBe(15)
    expect(await findTransfer(secretOf(url), 'export')).toBe(row)
    for (const kind of ['download', 'archive-entry', 'upload'] as const)
      expect(await findTransfer(secretOf(url), kind)).toBeNull()
  })

  it('stops at twenty waiting, on a count of its own', async () => {
    expect(MAX_EXPORT_URLS).toBe(20)
    for (let index = 0; index < MAX_EXPORT_URLS; index++)
      await createExportUrl(principal(), ORIGIN)
    const refusal = await createExportUrl(principal(), ORIGIN).then(
      () => null,
      (error: unknown) => error
    )
    expect(refusal).toBeInstanceOf(TransferLimitError)
    expect(refusal).toMatchObject({
      outcome: 'failure',
      message:
        'This connection already has 20 export URLs waiting. Use one, or wait: one that was never used expires 15 minutes after it was made.',
    })
    expect(table.rows).toHaveLength(MAX_EXPORT_URLS)
    // Download links and upload URLs are still to be had.
    await createDownloadUrl(principal(), ORIGIN, 'file-9')
    await createUploadUrl(principal(), ORIGIN, { options: {} })
  })

  it('goes to the first request only, and is kept a day for the download that took it', async () => {
    const row = seed({ kind: 'export', fileId: null })
    const claims = await Promise.all([claimExport(row.id), claimExport(row.id)])
    expect(claims.filter(Boolean)).toHaveLength(1)
    expect(await claimExport(row.id)).toBe(false)
    expect(row.claimedAt).toEqual(NOW)
    // A large account takes far longer to send than the URL had to start.
    expect(row.expiresAt).toEqual(minutes(EXPORT_HOLD_HOURS * 60))
    expect(EXPORT_HOLD_HOURS).toBe(24)
    // One conditional write each, so the database decides.
    expect(table.calls).toEqual(['updateMany', 'updateMany', 'updateMany'])
  })

  it('still counts while its download runs', async () => {
    for (let index = 0; index < MAX_EXPORT_URLS; index++) {
      const row = seed({ kind: 'export', fileId: null })
      await claimExport(row.id)
    }
    vi.setSystemTime(minutes(60))
    await expect(createExportUrl(principal(), ORIGIN)).rejects.toThrow(
      TransferLimitError
    )
  })

  it('does not go to a request that comes after its time, or for a URL that is not there', async () => {
    const row = seed({ kind: 'export', fileId: null, expiresAt: NOW })
    expect(await claimExport(row.id)).toBe(false)
    expect(row.claimedAt).toBeNull()
    expect(await claimExport('missing')).toBe(false)
  })

  it('is given back with the time it had when the export fails before a byte is sent', async () => {
    const row = seed({
      kind: 'export',
      fileId: null,
      createdAt: minutes(-5),
      expiresAt: minutes(EXPORT_MINUTES - 5),
    })
    await claimExport(row.id)
    await releaseExport(row.id)
    expect(row.claimedAt).toBeNull()
    // Fifteen minutes from when it was made, not from when it was taken.
    expect(row.expiresAt).toEqual(minutes(EXPORT_MINUTES - 5))
    expect(await claimExport(row.id)).toBe(true)
    expect(await claimExport(row.id)).toBe(false)
  })

  it('is gone once its download has ended', async () => {
    const row = seed({ kind: 'export', fileId: null })
    const other = seed({ kind: 'export', fileId: null })
    await claimExport(row.id)
    await endExport(row.id)
    expect(table.rows).toEqual([other])
    expect(await claimExport(row.id)).toBe(false)
    // Ending it twice, or releasing it afterwards, brings nothing back.
    await endExport(row.id)
    await releaseExport(row.id)
    expect(table.rows).toEqual([other])
  })

  it('never fails the request when it cannot be given back or removed', async () => {
    const row = seed({ kind: 'export', fileId: null })
    table.failing = true
    await expect(releaseExport(row.id)).resolves.toBeUndefined()
    await expect(endExport(row.id)).resolves.toBeUndefined()
  })
})

describe('sweeping expired transfers', () => {
  it('removes every expired URL and counts them', async () => {
    const live = seed({ expiresAt: minutes(1) })
    seed({ expiresAt: NOW })
    seed({ expiresAt: minutes(-30), credential: 'token:token-2' })
    seed({
      expiresAt: minutes(-1),
      kind: 'upload',
      claimedAt: minutes(-2),
      userId: 'someone-else',
    })
    expect(await deleteExpiredTransfers()).toBe(3)
    expect(table.rows).toEqual([live])
    expect(await deleteExpiredTransfers()).toBe(0)
  })

  it('measures against the time it is given', async () => {
    seed({ expiresAt: minutes(5) })
    expect(await deleteExpiredTransfers(minutes(4))).toBe(0)
    expect(await deleteExpiredTransfers(minutes(5))).toBe(1)
  })
})

describe('the cleanup worker', () => {
  let worker: ReturnType<typeof startTransferCleanupWorker> | undefined
  afterEach(() => {
    worker?.stop()
    worker = undefined
  })

  it('sweeps every 15 minutes, as one worker however often it is started', async () => {
    const live = seed({ expiresAt: minutes(60) })
    seed({ expiresAt: minutes(-1) })
    const soon = seed({ expiresAt: minutes(20) })
    worker = startTransferCleanupWorker()
    expect(startTransferCleanupWorker()).toBe(worker)
    await vi.advanceTimersByTimeAsync(15 * 60_000 - 1)
    expect(table.calls).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(table.calls).toEqual(['sweep'])
    expect(table.rows).toEqual([live, soon])
    await vi.advanceTimersByTimeAsync(15 * 60_000)
    // One sweep per interval: starting it twice did not double it.
    expect(table.calls).toEqual(['sweep', 'sweep'])
    expect(table.rows).toEqual([live])
  })

  it('tries again after a failed sweep, without logging what failed', async () => {
    seed({ expiresAt: minutes(-1) })
    table.failing = true
    worker = startTransferCleanupWorker()
    await vi.advanceTimersByTimeAsync(15 * 60_000)
    expect(table.warn.mock.calls).toEqual([
      ['Transfer URL cleanup unavailable; retrying on the next run.'],
    ])
    expect(table.rows).toHaveLength(1)
    table.failing = false
    await vi.advanceTimersByTimeAsync(15 * 60_000)
    expect(table.rows).toEqual([])
  })

  it('stops when told to', async () => {
    seed({ expiresAt: minutes(-1) })
    worker = startTransferCleanupWorker()
    worker.stop()
    await vi.advanceTimersByTimeAsync(60 * 60_000)
    expect(table.calls).toEqual([])
  })
})
