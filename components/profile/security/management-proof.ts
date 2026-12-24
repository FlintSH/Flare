import { type SecurityStatus, proofDue } from '@/components/auth/security-api'

type RefreshSecurity = () => Promise<{
  data?: SecurityStatus
  error: Error | null
}>

/** Reveal expired proof controls before submitting an account-security change. */
export async function checkManagementProof(
  refresh: RefreshSecurity,
  proof: { password?: string; code?: string },
  requirePasskey = false
): Promise<string | null> {
  const result = await refresh()
  if (result.error) throw result.error
  if (!result.data)
    throw new Error('Couldn’t refresh your security settings. Try again.')
  const status = result.data
  const due = proofDue(status, requirePasskey)
  if (!due) return null
  if (due === 'passkey')
    return 'Confirm with a passkey again to continue. Your passkey confirmation lasts five minutes.'
  if (due === 'sso')
    return 'Confirm your identity with SSO again before making this change.'
  if (!proof.password) return 'Enter your current password to continue.'
  if (status.twoFactorEnabled && !proof.code?.trim())
    return 'Enter an authenticator or recovery code to continue.'
  return null
}
