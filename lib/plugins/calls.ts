/**
 * The host calls of one background run, answered in Flare's own process:
 * `fetch`, `store` and `file.update`. Each is checked against what the
 * plugin was granted and, for changes to the file, against what the file's
 * owner may do now, through the services the API uses, so audit, locks and
 * the owner's role apply. The run counts what it sent and changed, which
 * Activity shows.
 *
 * A dry run goes through the same checks and stops short of acting: a
 * request answers the status its test names, the store is a throwaway copy
 * and a change is only noted, so a test refuses exactly what a live run
 * would.
 */
import { Prisma } from '@prisma/client'

import { withPluginAudit } from '@/lib/audit'
import { lockPluginStore, lockUserRow } from '@/lib/database/locks'
import { prisma } from '@/lib/database/prisma'
import { addFileExpiration, fileExpiry } from '@/lib/files/expiry'
import { insertFolder } from '@/lib/folders/service'
import { nameKey } from '@/lib/library/names'
import { EXPIRY_EFFECTS, allows } from '@/lib/permissions/actions'
import { getUserAccess } from '@/lib/permissions/server'

import {
  CallRefused,
  type FetchContext,
  FetchFailed,
  type RequestRecord,
  checkRequest,
  pluginFetch,
} from './fetch'
import type { CallAnswer } from './host'
import { BACKGROUND, STORE } from './limits'
import type { PluginPermission } from './manifest'
import {
  type UploadChanges,
  type UploadView,
  combineChanges,
  expiryDuration,
  readUploadResult,
} from './results'
import type { DropReason } from './uploads'
import { tagIdsFor } from './uploads'

type Field = keyof UploadChanges

export interface RunCallContext {
  plugin: {
    id: string
    name: string
    permissions: readonly PluginPermission[]
    network: readonly string[]
  }
  /** The store generation the run started with. */
  storeGen: number
  /** The person the run acts for: the file's owner. */
  actor: { id: string; name: string | null }
  fileId: string
  /** The file as the plugin sees it. */
  view: UploadView
  /** The plugin's secret settings, by name. */
  secrets: Readonly<Record<string, string>>
  /** For an action: its request limit, and the check before each one leaves. */
  send?: Pick<FetchContext, 'limit' | 'beforeSend'>
  /**
   * A dry run: the status each host answers (200 for any other). Nothing is
   * sent, kept or changed, and the owner's role isn't consulted.
   */
  dry?: {
    respond: Readonly<Record<string, number>>
    /**
     * Try it on the admin's own file: keep each request's path and body to
     * show them. A secret's path stays hidden.
     */
    detail?: boolean
  }
}

/** A request a dry run would have sent, as Try it shows it. */
export interface SimulatedRequest {
  method: string
  host: string
  /** `…` for a secret, whose path is the secret. */
  path: string
  body?: string
}

const BODY_SHOWN = 4 * 1024

const STORE_FULL = 'The store is full: it keeps at most 1 MB for each person'

/** What a stored value may be: whatever JSON can carry. */
function storedBytes(value: unknown) {
  return Buffer.byteLength(JSON.stringify(value ?? null))
}

function storeKey(args: unknown): string {
  const key = (args as { key?: unknown } | null)?.key
  if (typeof key !== 'string' || !key || key.length > STORE.keyLength)
    throw new CallRefused(
      `A store key is a string of 1 to ${STORE.keyLength} characters`
    )
  return key
}

/** The file was deleted, or changed hands, while the run was going. */
class FileGone extends Error {}

export class RunCalls {
  readonly requests: RequestRecord[] = []
  /** With `dry.detail`: what each request would have sent. */
  readonly simulated: SimulatedRequest[] = []
  /** A call was refused: if the run then fails, it isn't retried. */
  refused = false
  /** The file went away during the run: a failure then isn't the plugin's. */
  gone = false
  /** From a 429's `Retry-After`. */
  retryAfterMs?: number
  /** The changes that applied, shown only to the person the run acted for. */
  applied: UploadChanges = {}
  readonly fields = new Set<Field>()
  readonly dropped: Array<{ field: Field; reason: DropReason }> = []
  private updates = 0
  private writes = 0
  /** A dry run's store. */
  private readonly memory = new Map<string, { value: unknown; bytes: number }>()
  /** Calls still being answered. */
  private readonly pending = new Set<Promise<CallAnswer>>()
  private closed = false

  constructor(private readonly context: RunCallContext) {}

  /**
   * Waits for every call the run started, then takes no more. A plugin
   * that didn't await a call, or threw while one was going, can end before
   * the call does; the run is recorded, and its slot given back, only once
   * the call is done too.
   */
  async settle() {
    while (this.pending.size) await Promise.allSettled([...this.pending])
    this.closed = true
  }

  /** For `RunRequest.onCall`. */
  readonly answer = (name: string, args: unknown): Promise<CallAnswer> => {
    if (this.closed)
      return Promise.resolve({ error: { message: 'The run has ended' } })
    const call = this.call(name, args)
    this.pending.add(call)
    void call.finally(() => this.pending.delete(call)).catch(() => {})
    return call
  }

  private async call(name: string, args: unknown): Promise<CallAnswer> {
    try {
      switch (name) {
        case 'fetch':
          return await this.fetch(args)
        case 'store.get':
          return { value: await this.storeGet(storeKey(args)) }
        case 'store.set':
          await this.storeSet(
            storeKey(args),
            (args as { value?: unknown }).value
          )
          return { value: null }
        case 'store.delete':
          await this.storeDelete(storeKey(args))
          return { value: null }
        case 'file.update':
          await this.update(args)
          return { value: null }
        default:
          throw new CallRefused(`${name} is not available here`)
      }
    } catch (error) {
      if (error instanceof FileGone) {
        this.gone = true
        return { error: { message: 'The file was deleted' } }
      }
      if (error instanceof CallRefused) {
        this.refused = true
        return { error: { message: error.message } }
      }
      if (error instanceof FetchFailed)
        return { error: { message: error.message } }
      throw error
    }
  }

  private async fetch(args: unknown): Promise<CallAnswer> {
    const context: FetchContext = {
      network: this.context.plugin.network,
      secrets: this.context.secrets,
      requests: this.requests,
      ...this.context.send,
    }
    const response = this.context.dry
      ? this.simulate(
          checkRequest((args ?? {}) as never, context),
          Boolean(
            (args as { target?: { secret?: unknown } } | null)?.target?.secret
          )
        )
      : await pluginFetch((args ?? {}) as never, context)
    // From this request's own answer: others can be going at the same time.
    const { host } = response
    if (response.status >= 200 && response.status < 300)
      return { value: { status: response.status, ok: true } }
    if (response.retryAfterMs !== undefined)
      this.retryAfterMs = response.retryAfterMs
    return {
      error: {
        message: `Request to ${host} failed with status ${response.status}`,
        status: response.status,
        host,
      },
    }
  }

  private simulate(
    { url, method, body }: ReturnType<typeof checkRequest>,
    secret: boolean
  ): { status: number; host: string; retryAfterMs?: number } {
    const dry = this.context.dry!
    const status = dry.respond[url.hostname] ?? 200
    this.requests.push({ method, host: url.hostname, status })
    if (dry.detail)
      this.simulated.push({
        method,
        host: url.hostname,
        path: secret ? '/…' : `${url.pathname}${url.search}`,
        ...(body !== undefined && {
          body:
            body.length > BODY_SHOWN ? `${body.slice(0, BODY_SHOWN)}…` : body,
        }),
      })
    return { status, host: url.hostname }
  }

  private where(key: string) {
    return {
      pluginId_userId_gen_key: {
        pluginId: this.context.plugin.id,
        userId: this.context.actor.id,
        gen: this.context.storeGen,
        key,
      },
    }
  }

  private async storeGet(key: string) {
    if (this.context.dry) {
      const found = this.memory.get(key)
      return found ? { value: structuredClone(found.value) } : null
    }
    const row = await prisma.pluginStore.findUnique({
      where: this.where(key),
      select: { value: true },
    })
    return row ? { value: row.value } : null
  }

  private countWrite() {
    if (++this.writes > BACKGROUND.storeWrites)
      throw new CallRefused(
        `A run can write to its store at most ${BACKGROUND.storeWrites} times`
      )
  }

  /** Takes the person's store and checks it wasn't cleared since the run started. */
  private async writable(tx: Prisma.TransactionClient) {
    await lockPluginStore(tx, this.context.plugin.id, this.context.actor.id)
    const plugin = await tx.plugin.findUnique({
      where: { id: this.context.plugin.id },
      select: { storeGen: true },
    })
    if (!plugin || plugin.storeGen !== this.context.storeGen)
      throw new CallRefused(
        'The store was cleared by an update since this run started'
      )
  }

  private async storeSet(key: string, value: unknown) {
    if (value === undefined)
      throw new CallRefused('store.set needs a value; use store.delete')
    const bytes = storedBytes(value)
    this.countWrite()
    if (this.context.dry) {
      let used = bytes
      for (const [other, item] of this.memory)
        if (other !== key) used += item.bytes
      if (used > STORE.bytes) throw new CallRefused(STORE_FULL)
      this.memory.set(key, { value: structuredClone(value), bytes })
      return
    }
    // A required Json column takes a stored null only as JsonNull.
    const json =
      value === null ? Prisma.JsonNull : (value as Prisma.InputJsonValue)
    await prisma.$transaction(async (tx) => {
      await this.writable(tx)
      const used = await tx.pluginStore.aggregate({
        where: {
          pluginId: this.context.plugin.id,
          userId: this.context.actor.id,
          gen: this.context.storeGen,
          key: { not: key },
        },
        _sum: { bytes: true },
      })
      if ((used._sum.bytes ?? 0) + bytes > STORE.bytes)
        throw new CallRefused(STORE_FULL)
      const where = this.where(key)
      await tx.pluginStore.upsert({
        where,
        create: { ...where.pluginId_userId_gen_key, value: json, bytes },
        update: { value: json, bytes },
      })
    })
  }

  private async storeDelete(key: string) {
    this.countWrite()
    if (this.context.dry) {
      this.memory.delete(key)
      return
    }
    await prisma.$transaction(async (tx) => {
      await this.writable(tx)
      await tx.pluginStore.deleteMany({
        where: this.where(key).pluginId_userId_gen_key,
      })
    })
  }

  private async update(args: unknown) {
    if (this.updates >= BACKGROUND.updates)
      throw new CallRefused(
        `A run can call file.update at most ${BACKGROUND.updates} times`
      )
    const read = readUploadResult(
      args,
      this.context.view,
      this.context.plugin.permissions,
      'file.update'
    )
    if (!read.ok) throw new CallRefused(read.message)
    this.updates++
    const { changes } = read.outcome
    if (!Object.keys(changes).length) return
    const applied = this.context.dry ? changes : await this.apply(changes)
    if (this.context.dry)
      for (const field of Object.keys(changes) as Field[])
        this.fields.add(field)
    this.applied = combineChanges(this.applied, applied)
  }

  /**
   * Applies a change as far as the owner's role allows now. What it doesn't
   * allow is left out and noted on the run, never an error.
   */
  private async apply(changes: UploadChanges): Promise<UploadChanges> {
    const { actor, plugin, fileId } = this.context
    const access = await getUserAccess(actor.id)
    const drop = (field: Field, reason: DropReason) =>
      this.dropped.push({ field, reason })
    const audited = <T>(work: () => Promise<T>) =>
      withPluginAudit({ id: plugin.id, name: plugin.name }, work, actor)
    const applied: UploadChanges = {}
    await prisma.$transaction(async (tx) => {
      await lockUserRow(tx, actor.id)
      const file = await tx.file.findFirst({
        where: { id: fileId, userId: actor.id },
        select: {
          id: true,
          userId: true,
          name: true,
          visibility: true,
          folderId: true,
          uploadOptions: true,
        },
      })
      if (!file) throw new FileGone()
      if (changes.visibility) {
        if (!allows(access, 'shareFiles')) drop('visibility', 'role')
        else if (file.visibility !== 'PRIVATE') {
          await audited(() =>
            tx.file.update({
              where: { id: file.id },
              data: { visibility: 'PRIVATE' },
            })
          )
          applied.visibility = 'private'
        }
      }
      if (changes.expires) {
        const action =
          changes.expires.then === 'delete' ? 'DELETE' : 'SET_PRIVATE'
        const ms = expiryDuration(changes.expires.after)
        const expiry =
          ms === null ? null : fileExpiry(new Date(Date.now() + ms), action)
        if (
          !expiry ||
          !allows(access, 'manageExpiration') ||
          !allows(access, EXPIRY_EFFECTS[action])
        )
          drop('expires', 'role')
        else if (!(await audited(() => addFileExpiration(tx, file, expiry))))
          drop('expires', 'expires')
        else applied.expires = changes.expires
      }
      if (changes.folder) {
        if (!allows(access, 'moveFiles')) drop('folder', 'role')
        else {
          const existing = await tx.vaultFolder.findFirst({
            where: {
              userId: actor.id,
              parentId: null,
              normalizedName: nameKey(changes.folder),
            },
            select: { id: true, shareToken: true },
          })
          if (existing?.shareToken) drop('folder', 'shared')
          else {
            const folderId =
              existing?.id ??
              (
                await audited(() =>
                  insertFolder(
                    tx,
                    actor.id,
                    { name: changes.folder!, parentId: null },
                    { id: true }
                  )
                )
              ).id
            if (folderId !== file.folderId)
              await audited(() =>
                tx.file.update({
                  where: { id: file.id },
                  data: { folderId },
                })
              )
            applied.folder = changes.folder
          }
        }
      }
      if (changes.tags?.length) {
        if (!allows(access, 'tagFiles')) drop('tags', 'role')
        else {
          const tagIds = await audited(() =>
            tagIdsFor(tx, actor.id, changes.tags!)
          )
          // A tag the owner took off the file stays off.
          await audited(() =>
            tx.vaultFileTag.createMany({
              data: tagIds.map((tagId) => ({ fileId: file.id, tagId })),
              skipDuplicates: true,
            })
          )
          applied.tags = changes.tags
        }
      }
    })
    for (const field of Object.keys(applied) as Field[]) this.fields.add(field)
    return applied
  }
}
