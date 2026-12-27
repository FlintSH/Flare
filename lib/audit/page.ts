import { type AuditEvent, Prisma } from '@prisma/client'

import { prisma } from '@/lib/database/prisma'
import { unavailable } from '@/lib/http/errors'

import { type AuditQuery, auditWhere } from './query'
import type { AuditPage } from './types'

export const AUDIT_UNAVAILABLE =
  'Unable to load audit events. Check database availability and migrations.'

/**
 * Steps through the column's index one distinct value at a time instead of
 * scanning the entire audit table with `GROUP BY`.
 */
async function distinctValues(name: 'category' | 'action', limit: number) {
  const column = Prisma.raw(name)
  const rows = await prisma.$queryRaw<{ val: string }[]>`
    WITH RECURSIVE distinct_vals AS (
      (SELECT ${column} AS val FROM "AuditEvent" ORDER BY ${column} ASC LIMIT 1)
      UNION ALL
      SELECT next_row.${column} FROM distinct_vals d
      CROSS JOIN LATERAL (
        SELECT ${column} FROM "AuditEvent"
        WHERE ${column} > d.val
        ORDER BY ${column} ASC
        LIMIT 1
      ) next_row
    )
    SELECT val FROM distinct_vals LIMIT ${limit}
  `
  return rows.map((row) => row.val)
}

function hasNullByte(filters: AuditQuery) {
  return [
    filters.q,
    filters.category,
    filters.action,
    filters.actorId,
    filters.targetId,
    filters.requestId,
  ].some((value) => value?.includes('\0'))
}

/**
 * One page of audit events matching the filters, newest first, with every
 * category and action there is to filter by.
 */
export async function auditPage(
  filters: AuditQuery
): Promise<AuditPage<AuditEvent>> {
  const { page, limit } = filters
  const impossible = hasNullByte(filters)
  const where = impossible ? undefined : auditWhere(filters)
  const [events, total, categories, actions] = await Promise.all([
    impossible
      ? Promise.resolve<AuditEvent[]>([])
      : prisma.auditEvent.findMany({
          where,
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          skip: (page - 1) * limit,
          take: limit,
        }),
    impossible ? Promise.resolve(0) : prisma.auditEvent.count({ where }),
    distinctValues('category', 100),
    distinctValues('action', 500),
  ]).catch(unavailable(AUDIT_UNAVAILABLE))
  return {
    events,
    total,
    page,
    limit,
    pages: Math.max(1, Math.ceil(total / limit)),
    filters: { categories, actions },
  }
}
