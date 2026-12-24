export const RECOVERY_HEADER = 'x-flare-appearance-recovery'
export const RECOVERY_PATHS = ['/dashboard/settings']

export function recoveryRequestHeaders(
  original: Headers,
  pathname: string,
  requested: boolean,
  authenticated: boolean
): Headers {
  const headers = new Headers(original)
  // An incoming header is never evidence of permission. The server
  // middleware sets it only for the settings page after checking the session.
  headers.delete(RECOVERY_HEADER)
  if (authenticated && requested && RECOVERY_PATHS.includes(pathname))
    headers.set(RECOVERY_HEADER, '1')
  return headers
}
