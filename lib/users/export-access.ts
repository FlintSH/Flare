import { assertPermission, requireSession } from '@/lib/http/access'

/**
 * The signed-in account, when it may export its data: the same permissions
 * the streamed export needs. Prepared exports are for Flare's own pages, so
 * API credentials never authorize them.
 */
export async function requireExportOwner(request: Request) {
  const { user } = await requireSession(request, 'profile.export', {
    refuseApiCredentials: true,
  })
  assertPermission(user, 'files.read')
  assertPermission(user, 'links.read')
  return user
}
