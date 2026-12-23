import { publicOrigin } from '@/lib/security/public-origin'

/** Flare's public address without a trailing slash, as every generated link uses it. */
export function instanceOrigin(request: Request): string {
  return (publicOrigin()?.href ?? new URL(request.url).origin).replace(
    /\/+$/,
    ''
  )
}
