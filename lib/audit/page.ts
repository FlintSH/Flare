// react-doctor-disable-next-line react-doctor/nextjs-missing-metadata -- a library module, not a Next.js route page
import type { AuditEvent } from '@prisma/client'

import { prisma } from '@/lib/database/prisma'
import { unavailable } from '@/lib/http/errors'

import { type AuditQuery, auditWhere } from './query'
import type { AuditPage } from './types'

export const AUDIT_UNAVAILABLE =
  'Unable to load audit events. Check database availability and migrations.'

/**
 * Step through `"AuditEvent_category_createdAt_idx"` one distinct category at a
 * time instead of scanning the entire audit table with `GROUP BY`.
 */
function distinctAuditCategories() {
  return prisma.$queryRaw<{ val: string }[]>`
    WITH RECURSIVE distinct_vals AS (
      (SELECT category AS val FROM "AuditEvent" ORDER BY category ASC LIMIT 1)
      UNION ALL
      SELECT next_row.category FROM distinct_vals d
      CROSS JOIN LATERAL (
        SELECT category FROM "AuditEvent"
        WHERE category > d.val
        ORDER BY category ASC
        LIMIT 1
      ) next_row
    )
    SELECT val FROM distinct_vals LIMIT 100
  `
}

/**
 * Step through `"AuditEvent_action_createdAt_idx"` one distinct action at a
 * time instead of scanning the entire audit table with `GROUP BY`.
 */
function distinctAuditActions() {
  return prisma.$queryRaw<{ val: string }[]>`
    WITH RECURSIVE distinct_vals AS (
      (SELECT action AS val FROM "AuditEvent" ORDER BY action ASC LIMIT 1)
      UNION ALL
      SELECT next_row.action FROM distinct_vals d
      CROSS JOIN LATERAL (
        SELECT action FROM "AuditEvent"
        WHERE action > d.val
        ORDER BY action ASC
        LIMIT 1
      ) next_row
    )
    SELECT val FROM distinct_vals LIMIT 500
  `
}

/**
 * One page of audit events matching the filters, newest first, with every
 * category and action there is to filter by.
 */
export async function auditPage(
  filters: AuditQuery
): Promise<AuditPage<AuditEvent>> {
  const { page, limit } = filters
  const where = auditWhere(filters)
  const [events, total, categories, actions] = await Promise.all([
    prisma.auditEvent.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: (page - 1) * limit,
      take: limit,
    }),
    prisma.auditEvent.count({ where }),
    distinctAuditCategories(),
    distinctAuditActions(),
  ]).catch(unavailable(AUDIT_UNAVAILABLE))
  return {
    events,
    total,
    page,
    limit,
    pages: Math.max(1, Math.ceil(total / limit)),
    filters: {
      categories: categories.map((item) => item.val),
      actions: actions.map((item) => item.val),
    },
  }
}
