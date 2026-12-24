import type { AuthenticatedUser } from '@/lib/auth/api-auth'
import { requireAccount } from '@/lib/http/access'
import { clientNetwork } from '@/lib/security/client-ip'
import {
  rateLimit,
  rateLimitAccount,
  requestLimit,
  uploadLimiter,
} from '@/lib/security/rate-limit'

/**
 * Optional per-account uploads-per-minute ceiling configured by the operator
 * via `FLARE_UPLOAD_RATE_LIMIT`. Zero or unset means authenticated uploads are
 * uncapped so large multi-file and folder drops run at full speed.
 */
function authenticatedUploadLimit(): number {
  const raw = process.env.FLARE_UPLOAD_RATE_LIMIT?.trim()
  if (!raw) return 0
  const parsed = Number.parseInt(raw, 10)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0
}

/**
 * Protects upload start routes against unauthenticated floods without capping
 * authenticated multi-file or folder uploads:
 * 1. Consumes 1 point from the IP `uploadLimiter` (30/min) before touching the
 *    database, blocking unauthenticated or invalid-credential floods early.
 * 2. Authenticates the account via `requireAccount`.
 * 3. Rewards the IP point back once authentication succeeds so valid accounts
 *    can upload 1,000+ file folders at uncapped speed.
 * 4. Optionally enforces `FLARE_UPLOAD_RATE_LIMIT` per account when configured.
 */
export async function authorizeUploadRequest(
  request: Request
): Promise<AuthenticatedUser | Response> {
  const limited = await rateLimit(request, uploadLimiter)
  if (limited) return limited

  const user = await requireAccount(request)

  // Return the pre-auth IP point once the request is verified as an authorized
  // account. Guarded for unit tests that mock `uploadLimiter` as a stub object.
  if (typeof uploadLimiter.reward === 'function') {
    const ip = clientNetwork(request.headers) ?? '127.0.0.1'
    await uploadLimiter.reward(ip, 1).catch(() => {})
  }

  const perAccount = authenticatedUploadLimit()
  if (perAccount > 0) {
    const accountLimited = await rateLimitAccount(
      user.id,
      requestLimit(`upload-account:${perAccount}`, perAccount)
    )
    if (accountLimited) return accountLimited
  }

  return user
}
