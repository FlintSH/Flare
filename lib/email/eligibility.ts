import { localSignInAllowed } from '@/lib/config/oidc'

import { emailLinkAvailable } from './links'
import {
  type EmailPolicyUser,
  effectiveVerificationMode,
  hasVerifiedEmail,
  requiresEmailVerification,
  verificationDeadline,
} from './policy'
import type { EmailConfig } from './schema'

// What this instance's email offers and what an account may do with its own,
// one rule each, for the email routes, the workflows and the forms.
// Browser-safe.

/** How long an address waits before it can be sent another message. */
export const RESEND_SECONDS = 60

type SsoSettings = Parameters<typeof localSignInAllowed>[0]

export interface EmailStatusUser extends EmailPolicyUser {
  password: string | null
  pendingEmail: string | null
}

export const emailChangesEnabled = (config: EmailConfig) =>
  emailLinkAvailable(config, 'change')

/** The current address must approve a change, and it can't before it is verified. */
export const currentAddressMustVerify = (
  user: EmailPolicyUser,
  config: EmailConfig
) => config.changes.requireOldEmail && !hasVerifiedEmail(user, config)

/** Whether a verification link can be sent again: the account enrolled its address and hasn't verified it yet. */
export const canResendVerification = (
  user: EmailPolicyUser,
  config: EmailConfig
) =>
  config.enabled &&
  !hasVerifiedEmail(user, config) &&
  user.emailVerificationSource === 'pending_local'

export const passwordRecoveryAvailable = (
  config: EmailConfig,
  sso: SsoSettings
) => emailLinkAvailable(config, 'reset') && localSignInAllowed(sso)

export const emailCapabilities = (config: EmailConfig, sso: SsoSettings) => ({
  enabled: config.enabled,
  recoveryEnabled: passwordRecoveryAvailable(config, sso),
  verificationMode: effectiveVerificationMode(config),
})

export const userEmailStatus = (
  user: Omit<EmailStatusUser, 'password'>,
  config: EmailConfig
) => ({
  verified: hasVerifiedEmail(user, config),
  exempt: user.emailExempt,
  required: requiresEmailVerification(user, config),
  pendingEmail: user.pendingEmail,
  canResend: canResendVerification(user, config),
})

export function accountEmailStatus(
  user: EmailStatusUser,
  config: EmailConfig,
  sso: SsoSettings
) {
  const status = userEmailStatus(user, config)
  const canChangeEmail = emailChangesEnabled(config)
  return {
    ...emailCapabilities(config, sso),
    // The saved mode, also while email is disabled.
    verificationMode: config.verification.mode,
    ...status,
    canChangeEmail,
    canEnroll: config.enabled && !status.verified,
    requiresPassword: Boolean(user.password),
    requiresOldEmail: config.changes.requireOldEmail,
    resendSeconds: RESEND_SECONDS,
    graceEndsAt: config.verification.graceEndsAt,
    canRequestChange: canChangeEmail && !currentAddressMustVerify(user, config),
    verifyBy: verificationDeadline(user, config),
  }
}

export type EmailCapabilities = ReturnType<typeof emailCapabilities>
export type UserEmailStatus = ReturnType<typeof userEmailStatus>
export type AccountEmailStatus = ReturnType<typeof accountEmailStatus>
