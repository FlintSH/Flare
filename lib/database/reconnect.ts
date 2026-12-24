import type { PrismaClient } from '@prisma/client'

/** The query ran on a connection PostgreSQL has closed, or was closing. */
function lostConnection(error: unknown) {
  const { code, message } = (error ?? {}) as { code?: string; message?: string }
  return (
    code === 'P1017' || Boolean(message?.includes('terminating connection'))
  )
}

/**
 * Whether asking again is safe although the first try may have reached the
 * database: reads change nothing, and an audit row or a view counted twice
 * beats one that is missing.
 */
function repeatable(
  model: string | undefined,
  operation: string,
  args: unknown
) {
  if (/^(find|count$|aggregate$|groupBy$)/.test(operation)) return true
  if (model === 'AuditEvent') return operation.startsWith('create')
  if (model === 'File' && operation === 'update')
    return Object.keys((args as { data: object }).data).every(
      (field) => field === 'views' || field === 'downloads'
    )
  if (operation !== '$queryRaw') return false
  const sql = (args as { strings: string[] }).strings.join(' ')
  return /^\s*SELECT\b/i.test(sql) && !/\bFOR (UPDATE|SHARE)\b/i.test(sql)
}

/**
 * Keeps requests working after PostgreSQL restarts, when every connection in
 * Prisma's pool is dead. An ordinary query that fails on one leaves it in the
 * pool, and Prisma tests only connections unused for 15 seconds. A transaction
 * that can't begin takes its connection out, so this begins empty ones until
 * one works, and then asks again.
 */
export function withReconnect(base: PrismaClient): PrismaClient {
  let clearing: Promise<void> | undefined
  const clearDead = async () => {
    // More than any pool holds.
    for (let dead = 0; dead < 200; dead++)
      try {
        await base.$transaction((tx) => tx.$queryRaw`SELECT 1`)
        return
      } catch (error) {
        if (!lostConnection(error)) return
      }
  }
  return base.$extends({
    query: {
      async $allOperations({ model, operation, args, query }) {
        // A query that was running during the first round can put one more
        // dead connection back.
        for (let round = 0; ; round++)
          try {
            return await query(args)
          } catch (error) {
            if (!lostConnection(error)) throw error
            await (clearing ??= clearDead().finally(() => {
              clearing = undefined
            }))
            if (round === 5 || !repeatable(model, operation, args)) throw error
          }
      },
    },
  }) as unknown as PrismaClient
}
