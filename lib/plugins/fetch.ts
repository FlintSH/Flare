/**
 * `ctx.fetch` for background hooks. A request goes only to a host the
 * plugin was granted (`network`), over HTTPS on the default port, to public
 * addresses whatever `FLARE_WEBHOOK_ALLOW_PRIVATE_NETWORK` says, through the
 * transport webhooks use: pinned to the address that was checked, no
 * redirects, one 15 s timer, and an answer read up to 1 MB and dropped.
 * The plugin gets the status only.
 *
 * Flare owns the destination and the transport: the plugin can't set `Host`
 * or any other header that would change where or how the request goes.
 */
import {
  WebhookTargetError,
  resolveWebhookTarget,
} from '@/lib/integrations/security'
import { TransportError, sendPinned } from '@/lib/integrations/transport'

import { BACKGROUND, FETCH } from './limits'

/** A call a plugin made that Flare won't carry out: the plugin's mistake, so the run fails without retrying. */
export class CallRefused extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'CallRefused'
  }
}

/** A request that got no answer: retried with the run. */
export class FetchFailed extends Error {
  constructor(
    readonly host: string,
    readonly reason: TransportError['reason'] | 'address'
  ) {
    super(
      reason === 'timeout'
        ? `Request to ${host} timed out`
        : reason === 'too-large'
          ? `The answer from ${host} was larger than 1 MB`
          : reason === 'address'
            ? `${host} doesn't resolve to a public address`
            : `Request to ${host} failed`
    )
    this.name = 'FetchFailed'
  }
}

/** What Activity keeps of each request: never its path, query or body. */
export interface RequestRecord {
  method: string
  host: string
  status: number | null
  bytes?: number
  error?: FetchFailed['reason']
}

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const

/** Headers that decide where or how a request goes. Flare sets these. */
const TRANSPORT_HEADERS = new Set([
  'host',
  'connection',
  'content-length',
  'transfer-encoding',
  'te',
  'upgrade',
  'expect',
  'keep-alive',
  'trailer',
])

const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/

export interface FetchContext {
  /** The hosts the plugin was granted. */
  network: readonly string[]
  /** Its secret settings' values, by setting name. */
  secrets: Readonly<Record<string, string>>
  /** Requests this run has sent, which this adds to. */
  requests: RequestRecord[]
  /** At most this many a run; a background run's limit otherwise. */
  limit?: number
  /**
   * Called just before each request leaves, once it's checked and its
   * address found. Throwing `CallRefused` keeps it from being sent.
   */
  beforeSend?: () => Promise<void>
}

export interface FetchArgs {
  target?: { url?: unknown; secret?: unknown }
  method?: unknown
  headers?: unknown
  json?: unknown
  body?: unknown
}

function destination(args: FetchArgs, context: FetchContext): URL {
  const target = args.target ?? {}
  let text: string
  if (typeof target.secret === 'string') {
    const value = context.secrets[target.secret]
    if (value === undefined)
      throw new CallRefused(`settings.${target.secret} has no value`)
    text = value
  } else if (typeof target.url === 'string') text = target.url
  else throw new CallRefused('fetch needs a URL string or a secret setting')
  let url: URL
  try {
    url = new URL(text)
  } catch {
    throw new CallRefused('fetch needs a full URL, starting with https://')
  }
  if (url.protocol !== 'https:')
    throw new CallRefused('fetch only sends over https://')
  if (url.username || url.password)
    throw new CallRefused('fetch URLs can’t carry a user name or password')
  if (url.port) throw new CallRefused('fetch only uses the default HTTPS port')
  if (!context.network.includes(url.hostname))
    throw new CallRefused(
      `${url.hostname} isn’t in this plugin’s network list. Add it to network.`
    )
  url.hash = ''
  return url
}

function headersFor(value: unknown): Record<string, string> {
  if (value === undefined || value === null) return {}
  if (typeof value !== 'object' || Array.isArray(value))
    throw new CallRefused('headers must be an object of strings')
  const entries = Object.entries(value as Record<string, unknown>)
  if (entries.length > FETCH.headers)
    throw new CallRefused(`A request can have at most ${FETCH.headers} headers`)
  const headers: Record<string, string> = {}
  for (const [name, item] of entries) {
    const lower = name.toLowerCase()
    if (!HEADER_NAME.test(name))
      throw new CallRefused(`${name} isn’t a valid header name`)
    if (TRANSPORT_HEADERS.has(lower) || lower.startsWith('proxy-'))
      throw new CallRefused(`fetch can’t set the ${name} header; Flare sets it`)
    if (typeof item !== 'string')
      throw new CallRefused(`The ${name} header must be a string`)
    if (/[\r\n\0]/.test(item) || item.length > FETCH.headerBytes)
      throw new CallRefused(`The ${name} header’s value isn’t allowed`)
    headers[lower] = item
  }
  return headers
}

/** `Retry-After` in milliseconds, up to the longest Flare honours. */
export function retryAfterMs(value: string | string[] | undefined) {
  const text = Array.isArray(value) ? value[0] : value
  if (!text) return undefined
  const seconds = Number(text)
  const ms = Number.isFinite(seconds)
    ? seconds * 1000
    : Date.parse(text) - Date.now()
  if (!Number.isFinite(ms) || ms <= 0) return undefined
  return Math.min(ms, BACKGROUND.maxRetryAfterMs)
}

/** A request that passed Flare's checks, ready to send or simulate. */
export interface CheckedRequest {
  url: URL
  method: string
  headers: Record<string, string>
  body?: string
}

/**
 * Checks one `fetch` call against what the plugin was granted and Flare's
 * limits. Throws `CallRefused` for a request Flare won't send. A dry run
 * stops here, so it refuses exactly what a live run would.
 */
export function checkRequest(
  args: FetchArgs,
  context: FetchContext
): CheckedRequest {
  const limit = context.limit ?? BACKGROUND.requests
  if (context.requests.length >= limit)
    throw new CallRefused(`A run can send at most ${limit} requests`)
  const url = destination(args, context)
  const method =
    args.method === undefined ? 'GET' : String(args.method).toUpperCase()
  if (!(METHODS as readonly string[]).includes(method))
    throw new CallRefused(`fetch can’t send ${method} requests`)
  const headers = headersFor(args.headers)
  if (args.json !== undefined && args.body !== undefined)
    throw new CallRefused('Send json or body, not both')
  let body: string | undefined
  if (args.json !== undefined) {
    body = JSON.stringify(args.json)
    headers['content-type'] ??= 'application/json'
  } else if (args.body !== undefined) {
    if (typeof args.body !== 'string')
      throw new CallRefused('body must be a string; use json for a value')
    body = args.body
  }
  if (body !== undefined && method === 'GET')
    throw new CallRefused('A GET request has no body')
  if (body !== undefined && Buffer.byteLength(body) > FETCH.bodyBytes)
    throw new CallRefused('A request body can be at most 256 KB')
  return { url, method, headers, ...(body !== undefined && { body }) }
}

/**
 * Sends one request for a plugin. Answers its status, and `retryAfterMs`
 * from a 429. Throws `CallRefused` for a request Flare won't send and
 * `FetchFailed` for one that got no answer.
 */
export async function pluginFetch(
  args: FetchArgs,
  context: FetchContext
): Promise<{ status: number; host: string; retryAfterMs?: number }> {
  const { url, method, headers, body } = checkRequest(args, context)
  // Counted before anything is awaited, so calls in flight together can't
  // all pass the limit.
  const record: RequestRecord = { method, host: url.hostname, status: null }
  context.requests.push(record)
  let target: Awaited<ReturnType<typeof resolveWebhookTarget>>
  try {
    target = await resolveWebhookTarget(url.href, { allowPrivate: false })
  } catch (error) {
    if (!(error instanceof WebhookTargetError)) throw error
    record.error = 'address'
    throw new FetchFailed(url.hostname, 'address')
  }
  // Last, once nothing else is waited for before it leaves, so a change
  // made while the address was looked up still stops it. One it stops was
  // never sent, so it isn't listed.
  if (context.beforeSend)
    try {
      await context.beforeSend()
    } catch (error) {
      context.requests.splice(context.requests.indexOf(record), 1)
      throw error
    }
  try {
    const response = await sendPinned({
      url: target.url,
      address: target.address,
      method,
      headers: {
        ...headers,
        'user-agent': 'Flare-Plugins/1',
        ...(body !== undefined && {
          'content-length': Buffer.byteLength(body),
        }),
      },
      body,
      timeoutMs: FETCH.timeoutMs,
      maxResponseBytes: FETCH.responseBytes,
    })
    record.status = response.status
    record.bytes = response.bytes
    return {
      status: response.status,
      host: url.hostname,
      ...(response.status === 429 && {
        retryAfterMs: retryAfterMs(response.headers['retry-after']),
      }),
    }
  } catch (error) {
    if (!(error instanceof TransportError)) throw error
    record.error = error.reason
    throw new FetchFailed(url.hostname, error.reason)
  }
}

/** Removes every secret's value, raw and URL-encoded, from text a run keeps. */
export function scrubSecrets(
  text: string,
  secrets: Readonly<Record<string, string>>
): string {
  let output = text
  for (const [name, value] of Object.entries(secrets)) {
    if (!value) continue
    for (const form of new Set([
      value,
      encodeURIComponent(value),
      encodeURI(value),
    ]))
      output = output.split(form).join(`[secret ${name}]`)
  }
  return output
}
