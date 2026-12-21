import { listenOrigin } from '@/lib/http/listen-address'

import { publicOrigin } from './public-origin'

/**
 * Whether a browser sent this request from Flare's own pages: the public
 * origin, or the address Flare itself listens on, such as
 * `http://localhost:3000`. Never the `Host` or `X-Forwarded-Host` header.
 * Clients that send no Origin, such as scripts, pass.
 */
export function isSameOriginRequest(request: Request): boolean {
  if (request.headers.get('sec-fetch-site') === 'cross-site') return false
  const origin = request.headers.get('origin')
  return (
    !origin ||
    origin === publicOrigin()?.origin ||
    origin === listenOrigin(request.headers)
  )
}
