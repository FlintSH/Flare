import type { AuthenticatedUser } from '@/lib/auth/api-auth'
import { requireAccount } from '@/lib/http/access'
import { clientNetwork } from '@/lib/security/client-ip'
import {
  rateLimit,
  requestLimit,
  spendLimit,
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
 * large uploads from an account: each request takes a point from its IP address
 * (30 a minute) before the database is touched, and gets it back once signed in.
 */
export async function authorizeUploadRequest(
  request: Request
): Promise<AuthenticatedUser> {
  await rateLimit(request, uploadLimiter)

  const user = await requireAccount(request)

  const ip = clientNetwork(request.headers) ?? '127.0.0.1'
  await uploadLimiter.reward(ip, 1).catch(() => {})

  const perAccount = authenticatedUploadLimit()
  if (perAccount > 0)
    await spendLimit(
      requestLimit(`upload-account:${perAccount}`, perAccount),
      `user:${user.id}`
    )

  return user
}
