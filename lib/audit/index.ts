import { Prisma } from '@prisma/client'
import { randomUUID } from 'node:crypto'

import { withRequestScope } from '@/lib/runtime/request-scope'

import { auditContext } from './context'
import { auditedModels } from './models'
import { auditText, sanitizeAuditDetails } from './sanitize'
import type { AuditInput, AuditVia } from './types'

export {
  markAuditOverload,
  setAuditActor,
  setAuditOutcome,
  setAuditTarget,
  setAuditTool,
  skipAuditSuccess,
} from './context'
export type { AuditInput, AuditOutcome } from './types'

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
/**
 * Cap individual overload-shed events well below `AUDIT_QUEUE_LIMIT` so a
 * burst of `503` responses cannot fill the shared deferred queue and push
 * healthy reads back onto synchronous database inserts.
 */
const OVERLOAD_AUDIT_QUEUE_LIMIT = 500
const globalAudit = globalThis as typeof globalThis & {
  flareAuditWriter?: AuditWriter
  flareAuditBatchWriter?: AuditBatchWriter
  flareAuditDeferred?: {
    events: QueuedEvent[]
    draining?: Promise<void>
    omittedOverload?: number
  }
}
// Route bundles each load their own copy of this module; they share one queue.
const deferred = (globalAudit.flareAuditDeferred ??= {
  events: [],
  omittedOverload: 0,
})

/** The base Prisma client is injected to avoid recursive audit interception. */
export function configureAuditWriter(
  write: AuditWriter,
  writeMany?: AuditBatchWriter
) {
  globalAudit.flareAuditWriter = write
  globalAudit.flareAuditBatchWriter = writeMany
}

function reportAuditFailure(error: unknown) {
  // Never include input or raw database errors: either may contain secrets.
  const kind =
    error instanceof Error && /^[A-Za-z0-9_]{1,80}$/.test(error.name)
      ? error.name
      : 'UnknownError'
  const code =
    error &&
    typeof error === 'object' &&
    'code' in error &&
    typeof error.code === 'string' &&
    /^[A-Z0-9_]{1,20}$/.test(error.code)
      ? error.code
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
    via: context?.via,
    ...input,
    details: {
      // Capture absence too: a later flush must not inherit another token's identity.
      tokenId: context?.tokenId,
      agent: context?.agent,
      tool: context?.tool,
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
    via: event.via,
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
  let events: QueuedEvent[]
  try {
    events = inputs.map(inRequest)
  } catch (error) {
    reportAuditFailure(error)
    return
  }
  if (context?.pending) {
    for (const event of events) context.pending.push(event)
    return
  }
  for (let offset = 0; offset < events.length; offset += AUDIT_BATCH_SIZE)
    // react-doctor-disable-next-line react-doctor/async-await-in-loop -- batches are written in order to keep database load bounded
    await writeEvents(
      events.slice(offset, offset + AUDIT_BATCH_SIZE),
      events.length > 1
    )
}

/**
 * One bounded write. A failure, whether in building a row or in storing it,
 * is reported and never thrown.
 */
async function writeEvents(events: readonly QueuedEvent[], together: boolean) {
  const write = globalAudit.flareAuditWriter
  const writeMany = globalAudit.flareAuditBatchWriter
  if (!write) {
    reportAuditFailure(new Error('Audit writer unavailable'))
    return
  }
  try {
    const rows = events.map(({ createdAt, ...event }) => ({
      ...auditRow(event),
      ...(createdAt && { createdAt }),
    }))
    if (writeMany && together) await writeMany(rows)
    else
      for (const row of rows) {
        try {
          // react-doctor-disable-next-line react-doctor/async-await-in-loop -- fallback writes one row at a time so one failure does not drop the rest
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
    while (deferred.events.length || (deferred.omittedOverload ?? 0) > 0) {
      if (deferred.events.length) {
        const events = deferred.events.splice(0, AUDIT_BATCH_SIZE)
        await writeEvents(events, events.length > 1)
        continue
      }
      const omitted = deferred.omittedOverload ?? 0
      deferred.omittedOverload = 0
      if (omitted > 0)
        await writeEvents(
          [
            {
              action: 'system.overload_audit_summarized',
              category: 'system',
              outcome: 'failure',
              actorName: 'System',
              status: 503,
              details: { omitted },
              createdAt: new Date(),
            },
          ],
          false
        )
    }
  } finally {
    // Whatever happened, the next event starts a new drain.
    deferred.draining = undefined
  }
}

/**
 * Records an event without waiting for the write. Events queued while a write
 * is in progress go out together in the next one, so a burst of requests
 * costs a few inserts rather than one each. The event keeps the request,
 * actor and time it was queued under; the write runs outside that request.
 */
function recordAuditLater(input: AuditInput) {
  deferred.events.push({ ...inRequest(input), createdAt: new Date() })
  deferred.draining ??= auditContext.exit(drainDeferred)
}

/**
 * Capacity-shed responses never block on synchronous database writes: while
 * the deferred queue has room they batch normally, and past the limit they
 * roll into one summary counter flushed when the queue drains.
 */
function recordOverloadAudit(input: AuditInput) {
  if (deferred.events.length < OVERLOAD_AUDIT_QUEUE_LIMIT) {
    recordAuditLater(input)
    return
  }
  deferred.omittedOverload = (deferred.omittedOverload ?? 0) + 1
  deferred.draining ??= auditContext.exit(drainDeferred)
}

/** Resolves once every event `recordAuditLater` queued has been written. */
export async function auditSettled(): Promise<void> {
  // react-doctor-disable-next-line react-doctor/async-await-in-loop -- waits until a drain that started meanwhile has finished too
  while (deferred.draining) await deferred.draining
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
    // react-doctor-disable-next-line react-doctor/raw-sql-injection-risk -- the field is checked against the audited model's fixed field list above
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
       "targetId", "targetName", "requestId", method, route, via, details)
    SELECT gen_random_uuid()::text, ${row.action}, ${row.category},
      ${row.outcome}, ${row.actorId ?? null}, ${row.actorName ?? null},
      ${row.targetType ?? null},
      LEFT(${column(keys?.[0] ?? 'id')}, ${textLimits.targetId}::int),
      NULLIF(LEFT(${column(name)}, ${textLimits.targetName}::int), ''),
      ${row.requestId ?? null}, ${row.method ?? null}, ${row.route ?? null},
      ${row.via ?? null}, ${JSON.stringify(row.details)}::jsonb ||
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
    /**
     * Whether the request only reads, when its method doesn't say: a POST
     * that carries a read, such as an MCP tool call.
     */
    read?: boolean
    /** Marks every event of the request, whatever it records, as an agent's. */
    via?: AuditVia
    /** The MCP tool the request calls. */
    tool?: string
  },
  handle: () => Promise<Response>
): Promise<Response> {
  const method = request.method
  const started = Date.now()
  const action = options.action ?? `http.${method.toLowerCase()}`
  const category = options.category ?? 'requests'
  return auditContext.run(
    {
      requestId: randomUUID(),
      method,
      route: options.route,
      via: options.via,
      tool: options.tool,
    },
    () =>
      withRequestScope(async () => {
        try {
          const response = await handle()
          const outcome =
            auditContext.getStore()?.outcome ??
            (response.status === 401 || response.status === 403
              ? 'denied'
              : response.status >= 400
                ? 'failure'
                : 'success')
          if (
            outcome === 'success' &&
            (options.skipSuccess ?? auditContext.getStore()?.skipSuccess)
          )
            return response
          const event = {
            action,
            category,
            outcome,
            status: response.status,
            details: { durationMs: Date.now() - started },
          }
          // Capacity-shed responses never block on per-request DB inserts.
          // A read that succeeded answers without waiting for its own log
          // entry, unless too many already wait. Changes, refusals and
          // failures are recorded first.
          if (auditContext.getStore()?.deferOverload) recordOverloadAudit(event)
          else if (
            outcome === 'success' &&
            (options.read ?? (method === 'GET' || method === 'HEAD')) &&
            deferred.events.length < AUDIT_QUEUE_LIMIT
          )
            recordAuditLater(event)
          else await recordAudit(event)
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
        }
      })
  )
}
