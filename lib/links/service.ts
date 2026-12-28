import { Prisma } from '@prisma/client'
import { nanoid } from 'nanoid'

import { setAuditTarget } from '@/lib/audit'
import { countClick } from '@/lib/database/counts'
import { escapeLike } from '@/lib/database/like'
import { lockShortCode } from '@/lib/database/locks'
import { viaDirectPool } from '@/lib/database/pg'
import { prisma } from '@/lib/database/prisma'
import { readSnapshot } from '@/lib/database/read-snapshot'
import { HttpError } from '@/lib/http/errors'
import { pageWindow } from '@/lib/http/pagination'
import type {
  AccountShortLink,
  AccountShortLinkPage,
  ShortLink,
} from '@/lib/links/url'

const shortLinkSelect = {
  id: true,
  shortCode: true,
  targetUrl: true,
  clicks: true,
  createdAt: true,
  userId: true,
} satisfies Prisma.ShortenedUrlSelect
const accountLinkSelect = { ...shortLinkSelect, userId: false }

/** Codes are random, so another draw almost always finds a free one. */
const CODE_ATTEMPTS = 5
/** A custom ending someone else's link already uses, in any letter case. */
const ENDING_TAKEN = 'That ending is already taken. Choose another.'

const isPrismaCode = (error: unknown, code: string) =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === code

function linkView<Link extends { createdAt: Date }>(
  link: Link
): Omit<Link, 'createdAt'> & { createdAt: string } {
  return { ...link, createdAt: link.createdAt.toISOString() }
}

/**
 * A new link: under `code` when one is chosen, else under a free random
 * six-character code. A chosen ending is refused when any letter case of it is
 * in use; the lock makes the check and write atomic for that ending.
 */
export async function createShortLink(
  userId: string,
  targetUrl: string,
  code?: string
): Promise<ShortLink> {
  if (code) {
    try {
      return await prisma.$transaction(async (tx) => {
        await lockShortCode(tx, code)
        const taken = await tx.shortenedUrl.findFirst({
          where: {
            shortCode: { equals: escapeLike(code), mode: 'insensitive' },
          },
          select: { id: true },
        })
        if (taken) throw new HttpError(409, ENDING_TAKEN)
        return linkView(
          await tx.shortenedUrl.create({
            data: { shortCode: code, targetUrl, userId },
            select: shortLinkSelect,
          })
        )
      })
    } catch (error) {
      if (isPrismaCode(error, 'P2002')) throw new HttpError(409, ENDING_TAKEN)
      throw error
    }
  }
  for (let attempt = 1; ; attempt++) {
    try {
      return linkView(
        await prisma.shortenedUrl.create({
          data: { shortCode: nanoid(6), targetUrl, userId },
          select: shortLinkSelect,
        })
      )
    } catch (error) {
      // A fresh id can't collide, so a unique conflict means the code is taken.
      if (!isPrismaCode(error, 'P2002') || attempt === CODE_ATTEMPTS)
        throw error
    }
  }
}

/** Another account's link is refused rather than reported missing. */
async function withOwnLink<T>(
  userId: string,
  id: string,
  run: () => Promise<T>
): Promise<T> {
  const link = await prisma.shortenedUrl.findUnique({
    where: { id },
    select: { userId: true },
  })
  if (!link) throw new HttpError(404, 'URL not found')
  if (link.userId !== userId) throw new HttpError(403, 'Unauthorized')
  try {
    return await run()
  } catch (error) {
    if (isPrismaCode(error, 'P2025')) throw new HttpError(404, 'URL not found')
    throw error
  }
}

/**
 * Sends the owner's link somewhere else. The code, and so every copy of the
 * link already shared, stays; its clicks are kept.
 */
export function updateOwnShortLink(
  userId: string,
  id: string,
  targetUrl: string
): Promise<ShortLink> {
  return withOwnLink(userId, id, async () =>
    linkView(
      await prisma.shortenedUrl.update({
        where: { id },
        data: { targetUrl },
        select: shortLinkSelect,
      })
    )
  )
}

function linkSearch(query: string) {
  const contains = { contains: escapeLike(query), mode: 'insensitive' as const }
  return { OR: [{ shortCode: contains }, { targetUrl: contains }] }
}

async function findOwnShortLinks(
  where: Prisma.ShortenedUrlWhereInput,
  take?: number
): Promise<ShortLink[]> {
  const links = await prisma.shortenedUrl.findMany({
    where,
    orderBy: { createdAt: 'desc' },
    take,
    select: shortLinkSelect,
  })
  return links.map(linkView)
}

/** The owner's newest links whose ending or destination contains `query`. */
export const searchOwnShortLinks = (
  userId: string,
  query: string,
  take: number
) => findOwnShortLinks({ userId, ...linkSearch(query) }, take)

/** The owner's links, newest first; with `id`, just that one (if theirs). */
export const listOwnShortLinks = (userId: string, id?: string) =>
  findOwnShortLinks({ userId, ...(id ? { id } : {}) })

export async function deleteOwnShortLink(userId: string, id: string) {
  await withOwnLink(userId, id, () =>
    prisma.shortenedUrl.delete({ where: { id } })
  )
}

/**
 * One page of an account's links, newest first: 10 unless asked, at most 100.
 * An `offset` starts anywhere, in place of a page number.
 */
export async function listAccountShortLinks(
  userId: string,
  query: { page?: number; offset?: number; limit: number; search: string }
): Promise<AccountShortLinkPage> {
  const windowFor = (total: number) =>
    pageWindow(
      total,
      { page: 1, ...query },
      { defaultLimit: 10, maxLimit: 100 }
    )
  if (query.search.includes('\0')) {
    const { page, pages, limit } = windowFor(0)
    return { urls: [], pagination: { total: 0, pages, page, limit } }
  }
  const where: Prisma.ShortenedUrlWhereInput = {
    userId,
    ...(query.search ? linkSearch(query.search) : {}),
  }
  return readSnapshot(async (tx) => {
    const total = await tx.shortenedUrl.count({ where })
    const { page, pages, limit, skip } = windowFor(total)
    const links = await tx.shortenedUrl.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: query.offset ?? skip,
      take: limit,
      select: accountLinkSelect,
    })
    return {
      urls: links.map(linkView),
      pagination: { total, pages, page, limit },
    }
  })
}

/** One link of an account, by its id or else by its code; null when the account has none such. */
export async function findAccountShortLink(
  userId: string,
  { id, shortCode }: { id: string; shortCode: string }
): Promise<AccountShortLink | null> {
  const link =
    (await prisma.shortenedUrl.findFirst({
      where: { id, userId },
      select: accountLinkSelect,
    })) ??
    (await prisma.shortenedUrl.findFirst({
      where: { shortCode, userId },
      select: accountLinkSelect,
    }))
  return link && linkView(link)
}

/** Deletes by account and id together; any other link is missing. */
export async function deleteAccountShortLink(userId: string, id: string) {
  const { count } = await prisma.shortenedUrl.deleteMany({
    where: { id, userId },
  })
  if (!count) throw new HttpError(404, 'URL not found')
}

/** The destination for a code, counting the click; null for an unknown code. */
export async function followShortLink(
  shortCode: string
): Promise<string | null> {
  const link = await viaDirectPool(
    async (query) => {
      const [found] = await query<{
        id: string
        shortCode: string
        targetUrl: string
      }>(
        `SELECT "id", "shortCode", "targetUrl" FROM "ShortenedUrl"
         WHERE "shortCode" = $1`,
        [shortCode]
      )
      return found ?? null
    },
    () =>
      prisma.shortenedUrl.findUnique({
        where: { shortCode },
        select: { id: true, shortCode: true, targetUrl: true },
      })
  )
  if (!link) return null
  await countClick(link.id)
  // The click counter is not a separate change event; the request's audit
  // event names the link instead.
  setAuditTarget({ type: 'link', id: link.id, name: link.shortCode })
  return link.targetUrl
}
