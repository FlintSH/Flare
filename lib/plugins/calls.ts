/**
 * The host calls of one background run or action, answered in Flare's own
 * process: `fetch`, `store` and `file.update`. Each is checked here against
 * what the plugin was granted, the same way for a live run and a dry one, and
 * the run counts what it sent and changed, which Activity shows.
 *
 * `LiveCalls` (`live-calls.ts`) acts: it sends requests, keeps the store in
 * the database and changes the file through the services the API uses, so
 * audit, locks and the owner's role apply. `DryCalls`, below, goes through
 * the same checks and stops short of acting: a request answers the status
 * its test names, the store is a throwaway copy and a change is only noted,
 * so a test refuses exactly what a live run would. This file reaches no
 * database: the `flare-plugin` package runs tests with it on its own.
 */
import {
  CallRefused,
  type FetchArgs,
  type FetchContext,
  FetchFailed,
  type RequestRecord,
  checkRequest,
} from './fetch'
import type { CallAnswer } from './host'
import { BACKGROUND, STORE } from './limits'
import type { PluginPermission } from './manifest'
import {
  type UploadChanges,
  type UploadView,
  combineChanges,
  readUploadResult,
} from './results'
import type { DropReason } from './uploads'

export type Field = keyof UploadChanges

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
}

/** What a request answered, as the run sees it. */
export interface SentAnswer {
  status: number
  host: string
  retryAfterMs?: number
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

export const STORE_FULL =
  'The store is full: it keeps at most 1 MB for each person'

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
export class FileGone extends Error {}

/**
 * The checks every run's calls go through, live or dry. What a call then
 * does is up to the subclass.
 */
export abstract class RunCalls {
  readonly requests: RequestRecord[] = []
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
  /** Calls still being answered. */
  private readonly pending = new Set<Promise<CallAnswer>>()
  private closed = false

  constructor(protected readonly context: RunCallContext) {}

  /** Sends a request that passed the checks, or simulates it. */
  protected abstract send(
    args: FetchArgs,
    context: FetchContext
  ): Promise<SentAnswer>
  protected abstract read(key: string): Promise<{ value: unknown } | null>
  /** Keeps `value` under `key`, within the store's size. */
  protected abstract write(
    key: string,
    value: unknown,
    bytes: number
  ): Promise<void>
  protected abstract remove(key: string): Promise<void>
  /** Applies a change that passed the checks; answers what applied. */
  protected abstract change(changes: UploadChanges): Promise<UploadChanges>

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
          return { value: await this.read(storeKey(args)) }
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
    const response = await this.send((args ?? {}) as FetchArgs, {
      network: this.context.plugin.network,
      secrets: this.context.secrets,
      requests: this.requests,
      ...this.context.send,
    })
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

  private countWrite() {
    if (++this.writes > BACKGROUND.storeWrites)
      throw new CallRefused(
        `A run can write to its store at most ${BACKGROUND.storeWrites} times`
      )
  }

  private async storeSet(key: string, value: unknown) {
    if (value === undefined)
      throw new CallRefused('store.set needs a value; use store.delete')
    const bytes = storedBytes(value)
    this.countWrite()
    await this.write(key, value, bytes)
  }

  private async storeDelete(key: string) {
    this.countWrite()
    await this.remove(key)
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
    // Read after the await: calls in flight together each add theirs.
    const applied = await this.change(changes)
    this.applied = combineChanges(this.applied, applied)
  }
}

/** How a dry run answers: the status each host answers (200 for any other). */
export interface DryAnswers {
  respond: Readonly<Record<string, number>>
  /**
   * Try it on the admin's own file: keep each request's path and body to
   * show them. A secret's path stays hidden.
   */
  detail?: boolean
}

/**
 * A dry run's calls: nothing is sent, kept or changed, and the owner's role
 * isn't consulted.
 */
export class DryCalls extends RunCalls {
  /** With `detail`: what each request would have sent. */
  readonly simulated: SimulatedRequest[] = []
  /** The run's throwaway store. */
  private readonly memory = new Map<string, { value: unknown; bytes: number }>()

  constructor(
    context: RunCallContext,
    private readonly dry: DryAnswers
  ) {
    super(context)
  }

  protected async send(
    args: FetchArgs,
    context: FetchContext
  ): Promise<SentAnswer> {
    const { url, method, body } = checkRequest(args, context)
    const status = this.dry.respond[url.hostname] ?? 200
    this.requests.push({ method, host: url.hostname, status })
    if (this.dry.detail)
      this.simulated.push({
        method,
        host: url.hostname,
        path: (args as { target?: { secret?: unknown } }).target?.secret
          ? '/…'
          : `${url.pathname}${url.search}`,
        ...(body !== undefined && {
          body:
            body.length > BODY_SHOWN ? `${body.slice(0, BODY_SHOWN)}…` : body,
        }),
      })
    return { status, host: url.hostname }
  }

  protected async read(key: string) {
    const found = this.memory.get(key)
    return found ? { value: structuredClone(found.value) } : null
  }

  protected async write(key: string, value: unknown, bytes: number) {
    let used = bytes
    for (const [other, item] of this.memory)
      if (other !== key) used += item.bytes
    if (used > STORE.bytes) throw new CallRefused(STORE_FULL)
    this.memory.set(key, { value: structuredClone(value), bytes })
  }

  protected async remove(key: string) {
    this.memory.delete(key)
  }

  protected async change(changes: UploadChanges) {
    for (const field of Object.keys(changes) as Field[]) this.fields.add(field)
    return changes
  }
}
