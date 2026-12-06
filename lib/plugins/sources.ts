/**
 * Plugins installed from a link. Flare's server fetches the link through
 * the same pinned transport as a plugin's `fetch`: HTTPS, public addresses
 * only, 1 MB. It follows up to 3 redirects, since gist and S3-backed raw
 * links redirect, and checks each hop the same way.
 *
 * A link can carry a secret in its path, so Flare treats every source link
 * as sensitive: it keeps the link on the server for **Check for update**
 * and shows only its host. A link with a user name, password or query
 * string is refused outright, since signed and tokened links carry their
 * secret there.
 */
import {
  WebhookTargetError,
  resolveWebhookTarget,
} from '@/lib/integrations/security'
import { TransportError, sendPinned } from '@/lib/integrations/transport'

import { SOURCE_LINK } from './limits'

/** Why a link can't be installed from, in words for the admin. */
export class LinkProblem extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'LinkProblem'
  }
}

const REDIRECTS = new Set([301, 302, 303, 307, 308])
const MAX_LINK = 2048

/** A link a plugin may be installed from. The fragment, never sent, is dropped. */
export function checkLink(text: string): URL {
  let url: URL
  try {
    url = new URL(text.trim())
  } catch {
    throw new LinkProblem(
      'Enter the full link to a plugin, starting with https://.'
    )
  }
  if (url.protocol !== 'https:')
    throw new LinkProblem('Use a link that starts with https://.')
  url.hash = ''
  if (url.username || url.password || url.href.includes('?'))
    throw new LinkProblem(
      'Use a public link without ?…, or download the file and choose it.'
    )
  if (url.href.length > MAX_LINK)
    throw new LinkProblem('This link is too long.')
  return url
}

export interface FetchedSource {
  source: string
  /** The link's own host, the only part of it Flare shows. */
  host: string
  /** Where it ended up, when it redirected to another host. */
  via?: string
}

/** Fetches a plugin's source from a link `checkLink` accepted. */
export async function fetchSource(link: URL): Promise<FetchedSource> {
  const deadline = Date.now() + SOURCE_LINK.timeoutMs
  let url = link
  for (let hop = 0; ; hop++) {
    let target: Awaited<ReturnType<typeof resolveWebhookTarget>>
    try {
      // react-doctor-disable-next-line react-doctor/async-await-in-loop -- each hop depends on the one before
      target = await resolveWebhookTarget(url.href, { allowPrivate: false })
    } catch (error) {
      if (!(error instanceof WebhookTargetError)) throw error
      throw new LinkProblem(
        `Flare can only fetch plugins from public addresses, and ${url.hostname} isn’t one.`
      )
    }
    let response: Awaited<ReturnType<typeof sendPinned>>
    try {
      // react-doctor-disable-next-line react-doctor/async-await-in-loop -- each hop depends on the one before
      response = await sendPinned({
        url: target.url,
        address: target.address,
        method: 'GET',
        headers: { 'user-agent': 'Flare-Plugins/1', accept: '*/*' },
        timeoutMs: Math.max(1, deadline - Date.now()),
        maxResponseBytes: SOURCE_LINK.bytes,
        keepBody: true,
      })
    } catch (error) {
      if (!(error instanceof TransportError)) throw error
      throw new LinkProblem(
        error.reason === 'too-large'
          ? 'This plugin is larger than 1 MB.'
          : error.reason === 'timeout'
            ? `${url.hostname} didn’t answer in time.`
            : `Flare couldn’t reach ${url.hostname}.`
      )
    }
    if (REDIRECTS.has(response.status)) {
      if (hop >= SOURCE_LINK.redirects)
        throw new LinkProblem('This link redirects too many times.')
      url = nextHop(url, response.headers.location)
      continue
    }
    if (response.status !== 200)
      throw new LinkProblem(`${url.hostname} answered ${response.status}.`)
    let source: string
    try {
      source = new TextDecoder('utf-8', { fatal: true }).decode(response.body)
    } catch {
      throw new LinkProblem('This link isn’t a text file.')
    }
    return {
      source: source.replace(/^﻿/, ''),
      host: link.hostname,
      ...(url.hostname !== link.hostname && { via: url.hostname }),
    }
  }
}

/** Where a redirect leads. A hop may carry a query (signed links do); it's never kept. */
function nextHop(from: URL, location: string | undefined): URL {
  const refused = new LinkProblem(
    `${from.hostname} redirects somewhere Flare won’t follow.`
  )
  if (!location) throw refused
  let next: URL
  try {
    next = new URL(location, from)
  } catch {
    throw refused
  }
  next.hash = ''
  if (next.protocol !== 'https:' || next.username || next.password)
    throw refused
  return next
}
