import { emailLinkAvailable } from './links'
import type { EmailConfig } from './schema'

export const EMAIL_POLICY_SELECT = {
  email: true,
  emailVerified: true,
  emailVerifiedFor: true,
  emailVerificationSource: true,
  emailExempt: true,
} as const

export interface EmailPolicyUser {
  email: string | null
  emailVerified: Date | null
  emailVerifiedFor: string | null
  emailVerificationSource?: string | null
  emailExempt: boolean
  createdAt: Date
}

export type VerificationMode = EmailConfig['verification']['mode']

export const effectiveVerificationMode = (
  config: Pick<EmailConfig, 'enabled' | 'verification'>
): VerificationMode => (config.enabled ? config.verification.mode : 'off')

/** Whether a mode makes accounts verify their address before using Flare. */
export const isEnforcedVerificationMode = (mode: VerificationMode) =>
  mode === 'new_users' || mode === 'all_users'

/** A legacy timestamp alone never establishes mailbox ownership. */
export const hasVerifiedEmail = (
  user: Pick<
    EmailPolicyUser,
    'email' | 'emailVerified' | 'emailVerifiedFor' | 'emailVerificationSource'
  >,
  config?: Pick<EmailConfig, 'verification'>
) =>
  Boolean(
    user.email &&
    user.emailVerified &&
    user.emailVerifiedFor === user.email &&
    (user.emailVerificationSource === 'email' ||
      (user.emailVerificationSource === 'oidc' &&
        config?.verification.trustOidc))
  )

export const satisfiesEmailPolicy = (
  user: Omit<EmailPolicyUser, 'createdAt'>,
  config: Pick<EmailConfig, 'verification'>
) => user.emailExempt || hasVerifiedEmail(user, config)

export function requiresEmailVerification(
  user: EmailPolicyUser,
  config: EmailConfig,
  now = new Date()
) {
  if (!config.enabled || satisfiesEmailPolicy(user, config)) return false
  const policy = config.verification
  if (!isEnforcedVerificationMode(policy.mode)) return false
  const afterEnforcement = Boolean(
    policy.requiredSince && user.createdAt >= new Date(policy.requiredSince)
  )
  return policy.mode === 'new_users'
    ? afterEnforcement
    : afterEnforcement ||
        !policy.graceEndsAt ||
        now >= new Date(policy.graceEndsAt)
}

/**
 * When an account must verify its address to keep access: the end of the
 * all-user grace period that still lets it in. Null when no deadline applies.
 */
export function verificationDeadline(
  user: EmailPolicyUser,
  config: EmailConfig,
  now = new Date()
) {
  const { graceEndsAt } = config.verification
  return effectiveVerificationMode(config) === 'all_users' &&
    graceEndsAt &&
    !satisfiesEmailPolicy(user, config) &&
    !requiresEmailVerification(user, config, now)
    ? graceEndsAt
    : null
}

export const canRecoverPassword = (
  user: EmailPolicyUser & { password: string | null },
  config: EmailConfig
) =>
  emailLinkAvailable(config, 'reset') &&
  Boolean(user.password) &&
  hasVerifiedEmail(user, config)

/** All-user grace must not hide the loss of the last usable administrator. */
export const hasDurableEmailAccess = (
  user: EmailPolicyUser,
  config: EmailConfig
) =>
  effectiveVerificationMode(config) === 'all_users'
    ? satisfiesEmailPolicy(user, config)
    : !requiresEmailVerification(user, config)
