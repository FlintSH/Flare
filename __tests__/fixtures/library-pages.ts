// The `lists` scenario of direct-pool-child.ts: library pages from their one
// statement, over Prisma's pool and over the direct pool, against the same
// pages read model by model.
import { isDeepStrictEqual } from 'node:util'

import { viaDirectPool } from '@/lib/database/pg'
import { prisma } from '@/lib/database/prisma'
import { getFilesExpirationInfo } from '@/lib/files/expiry'
import {
  fileListItem,
  fileListSelect,
  fileOrderBy,
} from '@/lib/files/gallery-navigation'
import { fileListPage } from '@/lib/files/list'
import { fileListFilters } from '@/lib/files/list-filters'

const LIMIT = 7
const DAY = 86_400_000

/** Files with equal dates, sizes and names, so only the ID orders them. */
export async function createLibrary(userId: string) {
  const start = Date.parse('2026-03-01T00:30:00.250Z')
  const id = (index: number) => `${userId}l${index}`
  await prisma.vaultFolder.create({
    data: { id: `${userId}d`, userId, name: 'Trips', normalizedName: 'trips' },
  })
  for (const name of ['Work', 'alpha'])
    await prisma.vaultTag.create({
      data: {
        id: `${userId}${name}`,
        userId,
        name,
        normalizedName: name.toLowerCase(),
      },
    })
  await prisma.file.createMany({
    data: Array.from({ length: 40 }, (_, index) => ({
      id: id(index),
      name: index % 5 ? `100%_"done"\\${index % 7}.png` : 'Ünï 😀.txt',
      urlPath: `/${id(index)}`,
      path: `uploads/${id(index)}`,
      mimeType: index % 5 ? 'image/png' : 'text/plain',
      size: (index % 6) / 3,
      visibility: index % 4 ? ('PUBLIC' as const) : ('PRIVATE' as const),
      password: [null, 'hash', ''][index % 3],
      ocrText: index % 8 ? null : 'Invoice 42',
      uploadedAt: new Date(start + Math.floor(index / 3) * DAY),
      views: index % 4,
      downloads: index % 2,
      folderId: index % 3 ? null : `${userId}d`,
      userId,
    })),
  })
  await prisma.vaultFileTag.createMany({
    data: Array.from({ length: 40 }, (_, index) =>
      ['Work', 'alpha'].slice(index % 3).map((name) => ({
        fileId: id(index),
        tagId: `${userId}${name}`,
        excluded: index % 4 === 0,
      }))
    ).flat(),
  })
  const job = (
    index: number,
    action: string,
    scheduledAt: Date | null,
    status: 'SCHEDULED' | 'COMPLETED' = 'SCHEDULED'
  ) => ({
    type: index % 2 ? 'file.schedule-expiration' : 'file.expired',
    status,
    scheduledAt,
    payload: { fileId: id(index), action },
  })
  await prisma.event.createMany({
    data: [
      job(1, 'SET_PRIVATE', new Date(start + 9 * DAY)),
      job(1, 'DELETE', new Date(start + 5 * DAY)),
      job(2, 'something else', new Date(start + 7 * DAY)),
      job(3, 'DELETE', null),
      job(4, 'DELETE', new Date(start), 'COMPLETED'),
      job(5, 'SET_PRIVATE', new Date(start + DAY)),
    ],
  })
}

/** The page as Prisma's models answer it. */
async function modelPage(userId: string, query: URLSearchParams) {
  const { where } = fileListFilters(userId, query)
  const page = Number(query.get('page') || '1')
  const files = await prisma.file.findMany({
    where,
    orderBy: fileOrderBy(query.get('sortBy') || 'newest'),
    take: LIMIT,
    skip: (page - 1) * LIMIT,
    select: fileListSelect(userId),
  })
  const expiry = await getFilesExpirationInfo(files.map((file) => file.id))
  const total = await prisma.file.count({ where })
  return {
    files: files.map((file) => fileListItem(file, expiry.get(file.id) ?? null)),
    pagination: {
      total,
      pageCount: Math.ceil(total / LIMIT),
      page,
      limit: LIMIT,
    },
  }
}

/** Compares every sort with every filter; lists the queries that differ. */
export async function comparePages(userId: string) {
  const different: string[] = []
  let compared = 0
  let files = 0
  for (const sortBy of [
    'newest',
    'oldest',
    'largest',
    'smallest',
    'most-viewed',
    'least-downloaded',
    'name',
  ])
    for (const filter of [
      '',
      `folder=${userId}d&visibility=private,hasPassword`,
      `folder=unfiled&tag=${userId}Work`,
      'tag=untagged&types=image/png',
      'search=invoice',
      `search=${encodeURIComponent('100%_"DONE"\\')}`,
      'dateFrom=2026-03-04&dateTo=2026-03-09T00:30:00.250Z',
      `ids=${userId}l1,${userId}l7,missing`,
      'folder=missing',
    ])
      for (const page of ['1', '2']) {
        const query = new URLSearchParams(filter)
        query.set('sortBy', sortBy)
        query.set('page', page)
        query.set('limit', String(LIMIT))
        const answer = await fileListPage(userId, query)
        compared++
        files += answer.files.length
        if (!isDeepStrictEqual(answer, await modelPage(userId, query)))
          different.push(query.toString())
      }
  return { compared, files, different }
}

/**
 * How the pool's connection planned one page read ten times: for its values,
 * or with one plan kept for every account.
 */
export async function poolPlans(userId: string) {
  for (let run = 0; run < 10; run++)
    await fileListPage(userId, new URLSearchParams())
  return viaDirectPool(
    async (query) =>
      (
        await query<{ fresh: number; kept: number }>(
          `SELECT COALESCE(SUM(custom_plans), 0)::int AS fresh,
             COALESCE(SUM(generic_plans), 0)::int AS kept
           FROM pg_prepared_statements
           WHERE statement LIKE '%FROM ids JOIN "File"%'
             AND statement NOT LIKE '%pg_prepared_statements%'`,
          []
        )
      )[0],
    async () => null
  )
}

/** Whether the pool still answers while eight lists wait for the database. */
export async function poolBesideWaitingLists(userId: string) {
  let lists: Promise<unknown> = Promise.resolve()
  const answered = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`LOCK TABLE "File" IN ACCESS EXCLUSIVE MODE`
    lists = Promise.all(
      Array.from({ length: 8 }, () =>
        fileListPage(userId, new URLSearchParams())
      )
    )
    await Bun.sleep(300)
    return Promise.race([
      viaDirectPool(
        async (query) => (await query('SELECT 1', []), true),
        async () => false
      ),
      Bun.sleep(2000).then(() => false),
    ])
  })
  await lists
  return answered
}
