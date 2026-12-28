import { Prisma } from '@prisma/client'
import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'

import { utc } from '@/lib/database/utc'
import { loggers } from '@/lib/logger'
import { withRequestScope } from '@/lib/runtime/request-scope'

import { type AuditContext, auditContext } from './context'
import { auditedModels } from './models'
import { auditText, sanitizeAuditDetails } from './sanitize'
import type { AuditInput, AuditOutcome } from './types'

export type { AuditInput, AuditOutcome } from './types'

function updateContext(patch: Partial<AuditContext>) {
  const context = auditContext.getStore()
  if (context) Object.assign(context, patch)
}

/** Called only after authenticating the identity, never from request parameters. */
export const setAuditActor = ({
  id,
  name,
  tokenId,
}: {
  id: string
  name?: string | null
  tokenId?: string
}) => updateContext({ actorId: id, actorName: name ?? id, tokenId })

export const setAuditTarget = ({
  type,
  id,
  name,
}: {
  type: string
  id?: string
  name?: string
}) => updateContext({ targetType: type, targetId: id, targetName: name })

/** Preserve a security denial even when the HTTP response deliberately masks it as 404. */
export const setAuditOutcome = (outcome: AuditOutcome) =>
  updateContext({ outcome })

/** Name the request by what it turned out to ask for. */
export const setAuditAction = (action: string) => updateContext({ action })

/** Record this request only if it is refused or fails. */
export const skipAuditSuccess = () => updateContext({ skipSuccess: true })

/** Leave a `503` sent because Flare is too busy out of the audit log. */
export const markAuditOverload = () => updateContext({ overloaded: true })

/** An event, and when it happened if it is written later than that. */
type QueuedEvent = AuditInput & { createdAt?: Date }
type AuditWriter = (data: Prisma.AuditEventCreateManyInput) => Promise<unknown>
type AuditBatchWriter = (
  data: Prisma.AuditEventCreateManyInput[]
) => Promise<unknown>
const AUDIT_BATCH_SIZE = 500
/**
 * Events that may wait to be written. With this many waiting, the database is
 * not keeping up, and a request records its own event before it answers, as
 * every request once did, which slows requests down to what it can take.
 */
const AUDIT_QUEUE_LIMIT = 2_000
let writer: AuditWriter | undefined
let batchWriter: AuditBatchWriter | undefined
let readWriter: AuditBatchWriter | undefined
const deferred: { events: QueuedEvent[]; draining?: Promise<void> } = {
  events: [],
}

/**
 * The base Prisma client is injected to avoid recursive audit interception.
 * `writeReads` stores reads that succeeded, which nobody waits for.
 */
export function configureAuditWriter(
  write: AuditWriter,
  writeMany?: AuditBatchWriter,
  writeReads?: AuditBatchWriter
) {
  writer = write
  batchWriter = writeMany
  readWriter = writeReads
}

function reportAuditFailure(error: unknown) {
  // Never include input or raw database errors: either may contain secrets.
  const kind =
    error instanceof Error && /^[A-Za-z0-9_]{1,80}$/.test(error.name)
      ? error.name
      : 'UnknownError'
  const rawCode = (error as { code?: unknown } | null)?.code
  const code =
    typeof rawCode === 'string' && /^[A-Z0-9_]{1,20}$/.test(rawCode)
      ? rawCode
      : 'unknown'
  console.error(
    `[audit] Failed to persist an audit event (${kind}, ${code}); check database availability and migrations`
  )
}

const textLimits = {
  action: 150,
  category: 80,
  actorId: 200,
  actorName: 300,
  targetType: 80,
  targetId: 200,
  targetName: 500,
  requestId: 100,
  method: 12,
  route: 300,
}

function inRequest(input: AuditInput): AuditInput {
  const context = auditContext.getStore()
  return {
    requestId: context?.requestId,
    method: context?.method,
    route: context?.route,
    actorId: context?.actorId,
    actorName:
      context?.actorName ?? (context?.requestId ? 'Anonymous' : 'System'),
    targetType: context?.targetType,
    targetId: context?.targetId,
    targetName: context?.targetName,
    ...input,
    details: {
      // Capture absence too: a later flush must not inherit another token's identity.
      tokenId: context?.tokenId,
      ...input.details,
    },
  }
}

function auditRow(event: AuditInput): Prisma.AuditEventCreateManyInput {
  return {
    action: auditText(event.action, textLimits.action) ?? 'unknown',
    category: auditText(event.category, textLimits.category) ?? 'system',
    outcome: event.outcome ?? 'success',
    actorId: auditText(event.actorId, textLimits.actorId),
    actorName: auditText(event.actorName, textLimits.actorName),
    targetType: auditText(event.targetType, textLimits.targetType),
    targetId: auditText(event.targetId, textLimits.targetId),
    targetName: auditText(event.targetName, textLimits.targetName),
    requestId: auditText(event.requestId, textLimits.requestId),
    method: auditText(event.method, textLimits.method),
    route: auditText(event.route, textLimits.route),
    status: event.status,
    details: sanitizeAuditDetails(event.details) as Prisma.InputJsonValue,
  }
}

export async function recordAudit(input: AuditInput): Promise<void> {
  return recordAuditMany([input])
}

/** Flush all per-object evidence in bounded writes, retaining best-effort behavior. */
export async function recordAuditMany(
  inputs: readonly AuditInput[]
): Promise<void> {
  if (!inputs.length) return
  const context = auditContext.getStore()
  const events = inputs.map(inRequest)
  if (context?.pending) {
    for (const event of events) context.pending.push(event)
    return
  }
  for (let offset = 0; offset < events.length; offset += AUDIT_BATCH_SIZE)
    await writeEvents(
      events.slice(offset, offset + AUDIT_BATCH_SIZE),
      events.length > 1 ? batchWriter : undefined
    )
}

/**
 * One bounded write. A failure, whether in building a row or in storing it,
 * is reported and never thrown.
 */
async function writeEvents(
  events: readonly QueuedEvent[],
  writeMany: AuditBatchWriter | undefined
) {
  const write = writer
  if (!write) {
    reportAuditFailure(new Error('Audit writer unavailable'))
    return
  }
  try {
    const rows = events.map(({ createdAt, ...event }) => ({
      ...auditRow(event),
      ...(createdAt && { createdAt }),
    }))
    if (writeMany) await writeMany(rows)
    else
      for (const row of rows) {
        try {
          await write(row)
        } catch (error) {
          reportAuditFailure(error)
        }
      }
  } catch (error) {
    reportAuditFailure(error)
  }
}

async function drainDeferred() {
  try {
    // Start after the current turn, so the response that queued the first
    // event is on its way and events queued beside it share the write.
    await new Promise((resolve) => setImmediate(resolve))
    while (deferred.events.length) {
      const events = deferred.events.splice(0, AUDIT_BATCH_SIZE)
      await writeEvents(
        events,
        readWriter ?? (events.length > 1 ? batchWriter : undefined)
      )
    }
  } finally {
    // Whatever happened, the next event starts a new drain.
    deferred.draining = undefined
  }
}

/**
 * Records a read that succeeded without making its answer wait, unless too
 * many events already do. Changes, refusals and failures use `recordAudit`.
 */
export async function recordAuditRead(input: AuditInput): Promise<void> {
  if (deferred.events.length >= AUDIT_QUEUE_LIMIT) return recordAudit(input)
  deferred.events.push({ ...inRequest(input), createdAt: new Date() })
  deferred.draining ??= auditContext.exit(drainDeferred)
}

/**
 * Resolves once every event `recordAuditLater` queued has been written, or
 * after 5 seconds: a stopping server doesn't wait for a database that is away.
 */
export async function auditSettled(): Promise<void> {
  const drained = async () => {
    while (deferred.draining) await deferred.draining
  }
  await Promise.race([drained(), sleep(5_000)])
}

/**
 * Records a delete event for each `model` row matching `where`, for rows a
 * database cascade is about to remove, which the Prisma audit extension never
 * sees. It is one INSERT ... SELECT in the caller's transaction, so the events
 * commit with the deletion and no row is read into memory. The action,
 * category and target type come from `auditedModels`; `name` is the column
 * naming each row, and `copy` maps detail keys to columns. Every column must
 * be one of the model's audited fields.
 */
export async function recordCascadedDeletes(
  tx: Prisma.TransactionClient,
  model: 'File' | 'Invite',
  {
    where,
    name,
    copy,
    ...event
  }: {
    where: Record<string, string>
    name: string
    copy: Record<string, string>
    actorId: string
    actorName: string
    reason: string
  }
) {
  const { target, category, fields, keys } = auditedModels[model]!
  const column = (field: string) => {
    if (!fields.includes(field))
      throw new Error(`${model}.${field} is not an audited field`)
    return Prisma.raw(`"${field}"`)
  }
  const row = auditRow(
    inRequest({
      action: `${target}.delete`,
      category,
      targetType: target,
      actorId: event.actorId,
      actorName: event.actorName,
      details: { reason: event.reason },
    })
  )
  const copied = Object.entries(copy).map(
    ([detail, field]) => Prisma.sql`${detail}::text, ${column(field)}`
  )
  await tx.$executeRaw`
    INSERT INTO "AuditEvent"
      (id, action, category, outcome, "actorId", "actorName", "targetType",
       "targetId", "targetName", "requestId", method, route, "createdAt", details)
    SELECT gen_random_uuid()::text, ${row.action}, ${row.category},
      ${row.outcome}, ${row.actorId ?? null}, ${row.actorName ?? null},
      ${row.targetType ?? null},
      LEFT(${column(keys?.[0] ?? 'id')}, ${textLimits.targetId}::int),
      NULLIF(LEFT(${column(name)}, ${textLimits.targetName}::int), ''),
      ${row.requestId ?? null}, ${row.method ?? null}, ${row.route ?? null},
      ${utc(new Date())},
      ${JSON.stringify(row.details)}::jsonb ||
        ${copied.length ? Prisma.sql`jsonb_build_object(${Prisma.join(copied)})` : Prisma.sql`'{}'::jsonb`}
    FROM ${Prisma.raw(`"${model}"`)}
    WHERE ${Prisma.join(
      Object.entries(where).map(
        ([field, value]) => Prisma.sql`${column(field)} = ${value}`
      ),
      ' AND '
    )}
  `
}

/**
 * Record one HTTP request under its route template (never the actual path:
 * IDs and names belong in explicit target fields), with the actor and target
 * the handler sets, the outcome and the duration.
 */
export async function auditRequest(
  request: Request,
  options: {
    route: string
    action?: string
    category?: string
    skipSuccess?: boolean
    /** Record what the request's transactions change in one write with the request. */
    joinChanges?: boolean
    /**
     * Whether the request only reads, when its method doesn't say: a POST
     * that carries a read, such as an MCP tool call.
     */
    read?: boolean
  },
  handle: () => Promise<Response>
): Promise<Response> {
  const method = request.method
  const started = Date.now()
  const action = options.action ?? `http.${method.toLowerCase()}`
  const category = options.category ?? 'requests'
  const changes = options.joinChanges ? ([] as AuditInput[]) : undefined
  const run = async () => {
    try {
      const response = await handle()
      const context = auditContext.getStore()
      if (context?.overloaded) {
        loggers.api.warn('Too busy to answer a request', { action })
        return response
      }
      const outcome =
        context?.outcome ??
        (response.status === 401 || response.status === 403
          ? 'denied'
          : response.status >= 400
            ? 'failure'
            : 'success')
      if (
        (context?.skipSuccess ?? options.skipSuccess) &&
        outcome === 'success'
      )
        return response
      const event = {
        action: context?.action ?? action,
        category,
        outcome,
        status: response.status,
        details: { durationMs: Date.now() - started },
      }
      // A read that succeeded answers without waiting for its own log
      // entry, unless too many already wait. Changes, refusals and
      // failures are recorded first.
      if (
        outcome === 'success' &&
        (options.read ?? (method === 'GET' || method === 'HEAD')) &&
        deferred.events.length < AUDIT_QUEUE_LIMIT
      )
        await recordAuditRead(event)
      else await recordAuditMany([...(changes?.splice(0) ?? []), event])
      return response
    } catch (error) {
      await recordAudit({
        action,
        category,
        outcome: 'failure',
        status: 500,
        details: {
          durationMs: Date.now() - started,
          reason: 'Unhandled request error',
        },
      })
      throw error
    } finally {
      // Later work of this request records its own changes.
      const context = auditContext.getStore()
      if (context) context.committed = undefined
      await recordAuditMany(changes ?? [])
    }
  }
  return auditContext.run(
    {
      requestId: randomUUID(),
      method,
      route: options.route,
      committed: changes,
    },
    () => withRequestScope(run)
  )
}
