import type { LookupAddress } from 'node:dns'
import type { IncomingHttpHeaders } from 'node:http'
import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'

/**
 * One request to an address that was already resolved and checked
 * (`resolveWebhookTarget`): the connection goes to that address, so a second
 * DNS answer can't send it elsewhere, while TLS and `Host` use the URL's
 * name. Redirects aren't followed, the answer's body is counted and dropped
 * unless the caller keeps it, and one timer covers the whole request.
 * Webhooks and plugins send through it.
 */
export interface PinnedRequest {
  url: URL
  address: LookupAddress
  method: string
  headers: Record<string, string | number>
  body?: string | Buffer
  timeoutMs: number
  /** The most of the answer's body read before the request is stopped. */
  maxResponseBytes: number
  /** Keep the answer's body, as `body`. */
  keepBody?: boolean
}

export interface PinnedResponse {
  status: number
  headers: IncomingHttpHeaders
  /** The size of the answer's body. */
  bytes: number
  /** The answer's body, when the request asked to keep it. */
  body?: Buffer
}

/** Why a request got no answer. */
export class TransportError extends Error {
  constructor(
    readonly reason: 'timeout' | 'too-large' | 'network',
    message: string
  ) {
    super(message)
    this.name = 'TransportError'
  }
}

export function sendPinned(request: PinnedRequest): Promise<PinnedResponse> {
  const { url, address } = request
  return new Promise((resolve, reject) => {
    const requester = url.protocol === 'https:' ? httpsRequest : httpRequest
    const outgoing = requester(
      url,
      {
        method: request.method,
        agent: false,
        maxHeaderSize: 8192,
        lookup: (_hostname, options, callback) =>
          options.all
            ? callback(null, [address])
            : callback(null, address.address, address.family),
        headers: request.headers,
      },
      (response) => {
        let received = 0
        const chunks: Buffer[] = []
        response.on('data', (chunk: Buffer) => {
          received += chunk.length
          if (request.keepBody && received <= request.maxResponseBytes)
            chunks.push(chunk)
          if (received > request.maxResponseBytes) {
            const error = new TransportError(
              'too-large',
              `The answer is larger than ${request.maxResponseBytes} bytes.`
            )
            clearTimeout(timer)
            reject(error)
            outgoing.destroy(error)
          }
        })
        response.on('error', (error) =>
          reject(new TransportError('network', error.message))
        )
        response.on('end', () => {
          clearTimeout(timer)
          resolve({
            status: response.statusCode ?? 500,
            headers: response.headers,
            bytes: received,
            ...(request.keepBody && { body: Buffer.concat(chunks) }),
          })
        })
      }
    )
    const timer = setTimeout(() => {
      const error = new TransportError('timeout', 'The request timed out.')
      reject(error)
      outgoing.destroy(error)
    }, request.timeoutMs)
    outgoing.on('error', (error) => {
      clearTimeout(timer)
      reject(
        error instanceof TransportError
          ? error
          : new TransportError('network', error.message)
      )
    })
    outgoing.end(request.body)
  })
}
