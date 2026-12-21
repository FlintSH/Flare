import { getAccessSession } from '@/lib/auth'
import { hasPermission } from '@/lib/permissions/catalog'
import { getRequestHeaders, oncePerRequest } from '@/lib/runtime/request-scope'

import { RECOVERY_HEADER } from './recovery-request'

export async function isAppearanceRecovery(
  requestHeaders?: Headers
): Promise<boolean> {
  const check = async () => {
    const hdrs = requestHeaders ?? getRequestHeaders()
    if (hdrs?.get(RECOVERY_HEADER) !== '1') return false
    // Recheck the live session: a token's old admin role is not sufficient.
    const session = await getAccessSession()
    return hasPermission(session?.user, 'appearance.manage')
  }
  if (requestHeaders) return check()
  return oncePerRequest('customization:appearance-recovery', check)
}
