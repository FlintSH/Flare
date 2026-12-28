import { Prisma, type PrismaClient } from '@prisma/client'
import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'

import { viaDirectPool } from '@/lib/database/pg'
import { loggers } from '@/lib/logger'

import { auditContext } from './context'
import { configureAuditWriter, recordAudit, recordAuditMany } from './index'
import { type Words, auditedModels } from './models'
import type { AuditInput } from './types'

/** How long events of reads wait when the database can't be reached. */
const RETRY_MS = 500

type ColName<S extends string> = S extends `${infer K}:${string}` ? K : S
const EVENT_COLS =
  'id createdAt:timestamp(3) action category outcome actorId actorName targetType targetId targetName requestId method route status:int details:jsonb' as const
const eventColumns = EVENT_COLS.split(' ').map((col) => {
  const [name, type = 'text'] = col.split(':')
  return [name, type] as const
})
void (null as unknown as Record<
  ColName<Words<typeof EVENT_COLS>>,
  true
> satisfies Record<keyof Prisma.AuditEventCreateManyInput, true>)
const eventNames = eventColumns.map(([name]) => `"${name}"`).join(', ')

/**
 * One statement for any number of events. Like view counts, it answers before
 * the commit is on disk; `set_config` holds for its whole transaction, so it
 * must never share one.
 */
const INSERT_READS = `WITH e AS MATERIALIZED (
    SELECT *, set_config('synchronous_commit', 'off', true)
    FROM jsonb_to_recordset($1::text::jsonb)
      AS x(${eventColumns.map(([name, type]) => `"${name}" ${type}`).join(', ')})
  )
  INSERT INTO "AuditEvent" (${eventNames}) SELECT ${eventNames} FROM e`

/** PostgreSQL is stopping, starting or away, or Prisma got no connection. */
function unreachable(error: unknown): boolean {
  const { name, code, message } = error as Error & { code?: string }
  return (
    name === 'PrismaClientInitializationError' ||
    /^P(1\d{3}|2024|2028)$/.test(code ?? '') ||
    (name === 'PrismaClientUnknownRequestError' && message.includes('FATAL'))
  )
}

/**
 * Stores queued events of reads, which carry the time they happened. While
 * the database is away it keeps trying, and the events that follow wait in
 * their queue, which has a limit.
 */
async function insertReads(
  base: PrismaClient,
  events: Prisma.AuditEventCreateManyInput[]
): Promise<unknown> {
  // The same IDs each time: a write that broke off after it was saved adds
  // nothing.
  const data = events.map((event) => ({ id: randomUUID(), ...event }))
  // Prisma drops a dead connection only when a transaction can't begin on it.
  const withPrisma = () =>
    base.$transaction((tx) =>
      tx.auditEvent.createMany({ data, skipDuplicates: true })
    )
  let warned = false
  for (;;) {
    try {
      return await viaDirectPool<unknown>(
        (query) => query(INSERT_READS, [JSON.stringify(data)], 'write'),
        withPrisma
      )
    } catch (error) {
      if (!unreachable(error)) throw error
      if (!warned) loggers.db.warn('Could not save read events yet')
      warned = true
      await sleep(RETRY_MS)
    }
  }
}

type Row = Record<string, unknown>
type Delegate = {
  findUnique(args: { where: unknown; select: Row }): Promise<Row | null>
  findMany(args: { where: unknown; select: Row }): Promise<Row[]>
  createManyAndReturn(args: Row): Promise<Row[]>
  updateManyAndReturn(args: Row): Promise<Row[]>
}
const WRITE_OP =
  /^(?:(?:create|update)(?:Many(?:AndReturn)?)?|upsert|delete(?:Many)?)$/
const noisyFields = new Set(
  'updatedAt lastUsedAt storageUsed totpLastCounter counter'.split(' ')
)

function snapshot(row: Row | null | undefined, fields: readonly string[]): Row {
  if (!row) return {}
  const output: Row = {}
  for (const field of fields)
    if (row[field] !== undefined) output[field] = row[field]
  if (Array.isArray(row.roles))
    output.roleIds = row.roles.map((role) => (role as Row).id)
  return output
}

/** Add audit fields to the mutation itself, so a later reader cannot replace its result. */
function withAuditSelection(input: Row, required: Row): Row {
  const mode = input.select ? 'select' : 'include'
  const target = { ...(input[mode] as Row | undefined) }
  for (const [key, value] of Object.entries(required)) {
    if (mode === 'include' && value === true) continue
    const current = target[key]
    target[key] =
      value === true || !current
        ? value
        : current === true
          ? true
          : withAuditSelection(current as Row, (value as Row).select as Row)
  }
  return mode === 'select' || Object.keys(target).length
    ? { ...input, [mode]: target }
    : { ...input }
}

/** Return exactly the caller's projection, removing fields fetched only for auditing. */
function callerProjection(value: unknown, input: Row, required: Row): unknown {
  if (Array.isArray(value))
    return value.map((row) => callerProjection(row, input, required))
  if (!value || typeof value !== 'object') return value
  const row = value as Row
  const output: Row = input.select ? {} : { ...row }
  const requested = (input.select ?? input.include ?? {}) as Row
  for (const [key, selection] of Object.entries(requested)) {
    if (!selection) continue
    output[key] =
      typeof selection === 'object'
        ? callerProjection(
            row[key],
            selection as Row,
            ((required[key] as Row | undefined)?.select ?? {}) as Row
          )
        : row[key]
  }
  if (!input.select) {
    for (const [key, selection] of Object.entries(required))
      if (selection !== true && !requested[key]) delete output[key]
  }
  return output
}

/** The ids a bulk deletion lists. Without them its count cannot say which rows went. */
function listedIds(where: unknown): unknown[] | undefined {
  const id = (where as Row | undefined)?.id
  if (typeof id === 'string') return [id]
  const list = (id as Row | undefined)?.in
  return Array.isArray(list) ? list : undefined
}

/** The client with audited writes. A transaction takes a callback, not an array. */
export type AuditedClient = Omit<PrismaClient, '$transaction'> & {
  $transaction<R>(
    run: (tx: Prisma.TransactionClient) => Promise<R>,
    options?: Parameters<PrismaClient['$transaction']>[1]
  ): Promise<R>
}

async function auditOperation(
  base: PrismaClient,
  {
    model,
    operation,
    args,
    query,
  }: {
    model: Prisma.ModelName
    operation: string
    args: unknown
    query: (args: unknown) => Promise<unknown>
  }
) {
  const definition = auditedModels[model]
  if (
    !definition ||
    !WRITE_OP.test(operation) ||
    auditContext.getStore()?.prismaAuditDisabled
  )
    return query(args)
  const input = args as Row
  const data = (input.data ?? input.update ?? input.create ?? {}) as Row
  const changedFields = [
    ...new Set(
      (Array.isArray(data) ? data : [data]).flatMap((row) =>
        Object.keys(row as Row)
      )
    ),
  ].filter((field) => !noisyFields.has(field))
  if (
    operation.startsWith('update') &&
    changedFields.every((field) => definition.counters?.includes(field))
  )
    return query(args)
  const snapshotClient = auditContext.getStore()?.transactionClient ?? base
  const delegate = (snapshotClient as Record<string, Delegate>)[
    model[0].toLowerCase() + model.slice(1)
  ]
  const select: Row = {
    ...Object.fromEntries(definition.fields.map((field) => [field, true])),
    ...definition.select,
    ...(definition.roles && !operation.includes('Many')
      ? { roles: { select: { id: true } } }
      : {}),
  }
  const keys = definition.keys ?? ['id']
  const identity = (row: Row) => keys.map((key) => String(row[key])).join(':')
  const ids = operation === 'deleteMany' ? listedIds(input.where) : undefined
  let before: Row[] = []
  if (!operation.startsWith('create') && (operation !== 'deleteMany' || ids)) {
    try {
      const found = operation.includes('Many')
        ? await delegate.findMany({ where: input.where, select })
        : [await delegate.findUnique({ where: input.where, select })]
      before = found.filter((row): row is Row => Boolean(row))
    } catch {
      // Snapshot lookup must not change application behavior.
    }
  }
  // Built-in role initialization runs on ordinary reads and is not a change.
  if (
    operation === 'upsert' &&
    Object.keys((input.update as Row) ?? {}).length === 0 &&
    before.length
  )
    return query(args)
  const baseEvent = {
    action: `${definition.target}.${operation}`,
    category: definition.category,
    targetType: definition.target,
  }
  let result: unknown
  let returned: Row[] = []
  // PostgreSQL RETURNING identifies exactly the rows this bulk write changed,
  // including skipDuplicates and predicates that no longer match afterwards.
  const returningOp =
    operation === 'createMany'
      ? 'createManyAndReturn'
      : operation === 'updateMany'
        ? 'updateManyAndReturn'
        : null
  try {
    if (returningOp) {
      // Await inside run() because PrismaPromise is lazy and only starts on .then().
      returned = await auditContext.run(
        { ...auditContext.getStore(), prismaAuditDisabled: true },
        async () => await delegate[returningOp]({ ...input, select })
      )
      result = { count: returned.length }
    } else if (operation === 'deleteMany') {
      const { count } = (await query(args)) as { count: number }
      result = { count }
      // Every listed row was read and is gone. Otherwise one event gives only the count.
      if (count === ids?.length && count === before.length) returned = before
    } else {
      const rows = await query(withAuditSelection(input, select))
      returned = (Array.isArray(rows) ? rows : [rows]) as Row[]
      result = callerProjection(rows, input, select)
    }
  } catch (error) {
    await recordAudit({
      ...baseEvent,
      outcome: 'failure',
      targetId: typeof before[0]?.id === 'string' ? before[0].id : undefined,
      targetName:
        typeof before[0]?.name === 'string' ? before[0].name : undefined,
      details: { operation, changedFields, reason: 'Database mutation failed' },
    })
    throw error
  }
  const count =
    result && typeof result === 'object' && 'count' in result
      ? (result.count as number)
      : returned.length
  if (!count) return result
  const previousById = new Map(before.map((row) => [identity(row), row]))
  const isDelete = operation.startsWith('delete')
  const isCreate = operation.startsWith('create')
  const outcome = definition.failed?.(data) ? 'failure' : 'success'
  await recordAuditMany(
    (returned.length ? returned : [{}]).map((row) => {
      const old = isDelete
        ? row
        : isCreate
          ? undefined
          : previousById.get(identity(row))
      const details: Row = {
        operation,
        changedFields,
        count,
        before: snapshot(old, definition.fields),
        ...(old && !isDelete ? { beforeObserved: true } : {}),
      }
      if (!isDelete) {
        details.after = snapshot(row, definition.fields)
        if (definition.roles && data.roles && typeof data.roles === 'object') {
          const roles = data.roles as Row
          // Capture requested assignment IDs even when select omits roles.
          const assigned = roles.set ?? roles.connect
          if (Array.isArray(assigned))
            details.roleIds = assigned.map((role) => (role as Row).id)
        }
      }
      Object.assign(details, definition.details?.(row, old, operation))
      const name = definition.name ? definition.name(row) : row.name
      const target = row[keys[0]] ?? (input.where as Row | undefined)?.id
      return {
        ...baseEvent,
        outcome,
        targetId: typeof target === 'string' && target ? target : undefined,
        targetName: typeof name === 'string' ? name : undefined,
        details,
      }
    })
  )
  return result
}

/**
 * Records writes to the models in `auditedModels`. Audit events themselves
 * are written through `base`, so this extension never sees them.
 */
export function withPrismaAudit(base: PrismaClient): AuditedClient {
  configureAuditWriter(
    (data) => base.auditEvent.create({ data }),
    (data) => base.auditEvent.createMany({ data }),
    (data) => insertReads(base, data)
  )
  const extended = base.$extends({
    name: 'instance-audit',
    query: {
      $allModels: {
        $allOperations: (params) => auditOperation(base, params),
      },
    },
  }) as unknown as PrismaClient

  // Audit writes use a separate connection after commit. Writing before commit
  // would record rolled-back successes and could deadlock a busy connection pool.
  return new Proxy(extended, {
    get(target, property, receiver) {
      if (property !== '$transaction')
        return Reflect.get(target, property, receiver)
      return async (
        run: (tx: unknown) => Promise<unknown>,
        options?: unknown
      ) => {
        const pending: AuditInput[] = []
        const context = { ...auditContext.getStore(), pending }
        const transact = target.$transaction.bind(target) as (
          run: (tx: unknown) => Promise<unknown>,
          options?: unknown
        ) => Promise<unknown>
        let result: unknown
        try {
          result = await auditContext.run(context, () =>
            transact(
              (tx) =>
                auditContext.run({ ...context, transactionClient: tx }, () =>
                  run(tx)
                ),
              options
            )
          )
        } catch (error) {
          await recordAuditMany(
            pending.filter((event) => event.outcome === 'failure')
          )
          throw error
        }
        const committed = auditContext.getStore()?.committed
        if (committed) committed.push(...pending)
        else await recordAuditMany(pending)
        return result
      }
    },
  })
}
