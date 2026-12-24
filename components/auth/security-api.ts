export interface AccountPasskey {
  id: string
  name: string
  createdAt: string
  lastUsedAt: string | null
}

export interface SecurityStatus {
  twoFactorEnabled: boolean
  recoveryCodesRemaining: number
  hasPassword: boolean
  passkeys: AccountPasskey[]
  canUseRecentPasskey: boolean
  canUseRecentRecovery: boolean
  canUseRecentPasskeyRecovery: boolean
  canUseRecentSso: boolean
  passkeysAvailable: boolean
  passkeyRequired: boolean
  passkeyRecoveryCodesRemaining: number
}

export function hasRecentSecurityProof(status: SecurityStatus): boolean {
  return (
    status.canUseRecentPasskey ||
    status.canUseRecentPasskeyRecovery ||
    (!status.passkeyRequired && status.canUseRecentRecovery)
  )
}

/** The proof an account still has to give before a security change, or null. */
export function proofDue(
  status: SecurityStatus,
  requirePasskey = false
): 'passkey' | 'password' | 'sso' | null {
  if (
    requirePasskey ? status.canUseRecentPasskey : hasRecentSecurityProof(status)
  )
    return null
  if (requirePasskey || status.passkeyRequired) return 'passkey'
  if (status.hasPassword) return 'password'
  return status.canUseRecentSso ? null : 'sso'
}

export function recentSecurityProofName(status: SecurityStatus): string {
  return status.canUseRecentPasskey
    ? 'passkey'
    : status.canUseRecentPasskeyRecovery
      ? 'passkey recovery code'
      : 'recovery code'
}

export function passkeyError(error: unknown): string {
  if (error instanceof Error) {
    if (error.name === 'NotAllowedError') {
      return 'The passkey request was canceled or timed out. Try again when you are ready.'
    }
    if (error.name === 'InvalidStateError') {
      return 'This passkey is already registered. Choose another authenticator or use your existing passkey.'
    }
    if (error.name === 'SecurityError') {
      return 'Passkeys need the configured HTTPS address (or localhost). Open your instance at its usual address and try again.'
    }
    // A lost connection, in the browser's words.
    if (error instanceof TypeError)
      return 'Couldn’t complete the request. Try again.'
    return error.message
  }
  return 'Couldn’t use this passkey. Try again.'
}
