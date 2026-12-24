import {
  type SecurityStatus,
  hasRecentSecurityProof,
} from '@/components/auth/security-api'

/**
 * Rechecks what the server still accepts as proof before a security change is
 * sent. Returns what to ask the person for, or null when nothing is missing.
 */
export async function checkIdentityProof(
  refresh: () => Promise<{ data?: SecurityStatus; error: Error | null }>,
  proof: { password?: string; code?: string },
  {
    requirePasskey = false,
    passwordChange = false,
  }: { requirePasskey?: boolean; passwordChange?: boolean } = {}
): Promise<string | null> {
  const { data: status, error } = await refresh()
  if (error) throw error
  if (!status) throw new Error('Couldn’t confirm your identity. Try again.')
  if (passwordChange) {
    if (!status.hasPassword)
      return 'Change your SSO password with your identity provider.'
    if (!proof.password) return 'Enter your current password to continue.'
  }
  const recent = requirePasskey
    ? status.canUseRecentPasskey
    : hasRecentSecurityProof(status)
  if (recent) return null
  if (requirePasskey || status.passkeyRequired)
    return 'Confirm with a passkey again to continue. Your passkey confirmation lasts five minutes.'
  if (!status.hasPassword)
    return status.canUseRecentSso
      ? null
      : 'Confirm your identity with SSO again before making this change.'
  if (!proof.password) return 'Enter your current password to continue.'
  if (status.twoFactorEnabled && !proof.code?.trim())
    return 'Enter an authenticator or recovery code to continue.'
  return null
}
