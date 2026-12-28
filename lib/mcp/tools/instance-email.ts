import * as z from 'zod'

import { setAuditTarget } from '@/lib/audit'
import { emailPolicyImpact, testSavedEmailSettings } from '@/lib/email/admin'
import {
  type EmailConfigBuilder,
  VerifyEveryoneUnconfirmed,
  resolveEmailConfig,
  saveEmailConfig,
} from '@/lib/email/config'
import { emailEnvironmentName } from '@/lib/email/environment'
import { limitEmailRequestBy } from '@/lib/email/rate-limit'
import { type EmailConfig, emailConfigSchema } from '@/lib/email/schema'
import { HttpError } from '@/lib/http/errors'
import { requireActorPermission } from '@/lib/permissions/server'

import { camelKeys, compact } from '../results'
import { ToolError, defineTool } from '../tool'
import { emailSection, sectionSchema } from './instance-views'
import { sentence } from './shared'

/**
 * The email settings an agent may change, and the test of the saved ones.
 * Where account mail goes stays in the browser: no argument here reaches the
 * SMTP connection, the address put in emailed links (`publicUrl`) or whether
 * single sign-on addresses count as verified (`verification.trustOidc`). A
 * change is merged onto the saved document under the saving transaction's
 * locks, so those fields are saved exactly as they were.
 */

// The bounds are the settings schema's own, without its defaults.
const shape = emailConfigSchema.shape
const sections = {
  recovery: shape.recovery.unwrap().shape,
  verification: shape.verification.unwrap().shape,
  changes: shape.changes.unwrap().shape,
  limits: shape.limits.unwrap().shape,
  branding: shape.branding.unwrap().shape,
}

const logoUrl = z
  .string()
  .max(2048)
  .refine(
    (value) => !/[\u0000-\u001f\u007f]/.test(value),
    'Use a URL without control characters'
  )
  .refine(
    (value) => sections.branding.logoUrl.unwrap().safeParse(value).success,
    'Use an HTTP(S) URL without credentials, query, or fragment'
  )

const emailInput = z.strictObject({
  enabled: z
    .boolean()
    .optional()
    .describe(
      'Send account email. Turning it off cancels mail waiting to be sent. Turning it on needs the SMTP connection, a sender address and the public address, set in the browser'
    ),
  from_name: shape.fromName.unwrap().optional(),
  from_address: shape.fromAddress
    .unwrap()
    .optional()
    .describe('The sender address; an empty string clears it'),
  reply_to: shape.replyTo.unwrap().optional(),
  recovery: z
    .strictObject({
      enabled: sections.recovery.enabled
        .unwrap()
        .optional()
        .describe('Let people reset a forgotten password by email'),
      rotate_upload_token: sections.recovery.rotateUploadToken
        .unwrap()
        .optional()
        .describe("Replace the account's upload token after a reset"),
    })
    .optional(),
  verification: z
    .strictObject({
      mode: sections.verification.mode
        .unwrap()
        .optional()
        .describe(
          'off; optional; new_users: new accounts must verify; all_users: every account must, after the grace period. Moving to all_users needs `apply_to_existing`'
        ),
      grace_days: sections.verification.graceDays.unwrap().optional(),
      admin_created: sections.verification.adminCreated
        .unwrap()
        .optional()
        .describe('Whether accounts an administrator creates must verify'),
    })
    .optional(),
  apply_to_existing: z
    .boolean()
    .optional()
    .describe(
      'Confirms requiring verification of every existing account, as the Email tab asks before it does. A call without it is refused with how many accounts that would shut out'
    ),
  changes: z
    .strictObject({
      enabled: sections.changes.enabled
        .unwrap()
        .optional()
        .describe('Let people change their own email address'),
      require_old_email: sections.changes.requireOldEmail.unwrap().optional(),
    })
    .optional(),
  limits: z
    .strictObject({
      daily_limit: sections.limits.dailyLimit.unwrap().optional(),
    })
    .optional(),
  branding: z
    .strictObject({
      instance_name: sections.branding.instanceName.unwrap().optional(),
      logo_url: logoUrl
        .optional()
        .describe(
          'An http(s) image address. Mail clients load it from wherever it points, which tells that server when mail is opened'
        ),
      accent_color: sections.branding.accentColor.unwrap().optional(),
      footer: sections.branding.footer.unwrap().optional(),
      support_address: sections.branding.supportAddress.unwrap().optional(),
      subject_prefix: sections.branding.subjectPrefix.unwrap().optional(),
      verification_subject: sections.branding.verificationSubject
        .unwrap()
        .optional(),
      reset_subject: sections.branding.resetSubject.unwrap().optional(),
      change_subject: sections.branding.changeSubject.unwrap().optional(),
      intro_text: sections.branding.introText.unwrap().optional(),
    })
    .optional(),
})
type EmailInput = z.infer<typeof emailInput>

/** Each argument, as the path of the email setting it changes. */
function emailChanges(args: EmailInput): [string, unknown][] {
  const { apply_to_existing: _confirmed, ...settings } = args
  return Object.entries(camelKeys(settings)).flatMap(
    ([name, value]): [string, unknown][] =>
      typeof value === 'object'
        ? Object.entries(value).map(([field, entry]) => [
            `${name}.${field}`,
            entry,
          ])
        : [[name, value]]
  )
}

/**
 * The saved document with the call's changes on top. The password is sent
 * blank, which `prepareEmailConfig` reads as "keep the saved one"; every
 * other field the call does not name, the SMTP connection, `publicUrl` and
 * `trustOidc` among them, is the saved value as it is.
 */
export function mergeEmailChanges(
  saved: EmailConfig,
  changes: readonly [string, unknown][]
): EmailConfig {
  const merged = structuredClone(saved)
  for (const [path, value] of changes) {
    const [section, field] = path.split('.')
    Object.assign(field ? merged[section as 'recovery'] : merged, {
      [field ?? section]: value,
    })
  }
  merged.smtp.password = ''
  return merged
}

/** Refuses a change to a setting the server's environment sets: it would be ignored. */
function refuseManaged(
  saved: EmailConfig,
  changes: readonly [string, unknown][]
) {
  const { managedFields } = resolveEmailConfig(saved, process.env, {
    decryptPassword: false,
  })
  const envManaged = new Set(managedFields)
  const managed = changes
    .map(([path]) => path)
    .filter((path) => envManaged.has(path))
  if (managed.length)
    throw new ToolError(
      `Nothing was saved: ${managed
        .map((path) => `${path} is set by ${emailEnvironmentName(path)}`)
        .join(
          ', '
        )} in the server's environment, so it cannot be changed here. Leave it out, or ask whoever runs the server.`
    )
}

const updateEmailSettingsTool = defineTool({
  name: 'update_email_settings',
  description:
    "Change some email settings: whether email is on, the sender name and address, reply-to, password recovery, email verification, email address changes, the daily sending limit, and branding (text, subjects, support address, accent color and a logo URL, which mail clients load from wherever it points). Fields left out stay as they are. The SMTP connection, the public address put in emailed links, and whether single sign-on addresses count as verified are not changeable here: they stay in the browser, so mail cannot be sent somewhere new. Requiring verification of every existing account needs `apply_to_existing: true`; without it the call is refused with how many accounts it would shut out once the grace period ends. Settings the server's environment sets are refused. Answers the email settings as get_instance_settings shows them.",
  input: emailInput,
  output: z.object({ email: sectionSchema }),
  async run(args, context) {
    const changes = emailChanges(args)
    if (!changes.length)
      throw new ToolError(
        args.apply_to_existing !== undefined
          ? '`apply_to_existing` confirms a change to `verification.mode`; give the change with it.'
          : 'Nothing to change. Give at least one setting; get_instance_settings shows them with `sections: ["email"]`.'
      )
    setAuditTarget({ type: 'settings', name: 'email' })
    const userId = context.principal.user.id

    let view: Awaited<ReturnType<typeof saveEmailConfig>>
    try {
      view = await saveEmailConfig(
        (async (saved, tx) => {
          // The route checks this only on entry; it is a key permission, so
          // it is read again under the lock before the save.
          await requireActorPermission(tx, userId, 'settings.email')
          refuseManaged(saved, changes)
          return mergeEmailChanges(saved, changes)
        }) satisfies EmailConfigBuilder,
        { applyToExisting: args.apply_to_existing === true }
      )
    } catch (error) {
      if (error instanceof ToolError) throw error
      // Say what a switch to verifying everyone does, as the Email tab does.
      if (error instanceof VerifyEveryoneUnconfirmed) {
        const { affectedUsers, unverifiedUsers } = await emailPolicyImpact(
          error.effective
        )
        throw new ToolError(
          `Nothing was saved: requiring every account to verify its email shuts out ${affectedUsers} account${affectedUsers === 1 ? '' : 's'} without a verified address once the ${error.effective.verification.graceDays}-day grace period ends (${unverifiedUsers} unverified now). Call again with \`apply_to_existing: true\` to confirm.`
        )
      }
      if (error instanceof HttpError)
        throw new ToolError(
          `Nothing was saved: ${sentence(error.message)}`,
          error.status === 403 ? 'denied' : 'failure'
        )
      if (error instanceof z.ZodError)
        throw new ToolError(
          `Nothing was saved: ${error.issues
            .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
            .join('; ')}`
        )
      throw error
    }
    return { structured: { email: await emailSection(view) } }
  },
})

const sendTestEmailTool = defineTool({
  name: 'send_test_email',
  description:
    'Test the saved email settings: `connection` connects and signs in to the SMTP server; `send` also sends one test message to `recipient`. It uses only the settings as saved, never anything else, and works while email sending is off. `send` delivers real mail and counts toward the daily sending limit. To change the SMTP connection, an administrator uses the Email tab in the browser.',
  input: z.strictObject({
    action: z
      .enum(['connection', 'send'])
      .describe(
        'connection: connect and sign in only; send: also send one message'
      ),
    recipient: z
      .email()
      .max(254)
      .optional()
      .describe('Where `send` delivers the test message'),
  }),
  output: z.object({
    action: z.enum(['connection', 'send']),
    message: z.string(),
  }),
  async run(args, context) {
    if (args.action === 'send' && !args.recipient)
      throw new ToolError('Give a `recipient` for the test message.')
    if (args.action === 'connection' && args.recipient)
      throw new ToolError(
        '`recipient` is for `send`. Leave it out to test the connection only.'
      )
    setAuditTarget({ type: 'settings', name: 'email' })
    await limitEmailRequestBy(
      `account:${context.principal.user.id}`,
      args.recipient
    )
    try {
      const message = await testSavedEmailSettings(
        compact({ action: args.action, recipient: args.recipient })
      )
      return { structured: { action: args.action, message } }
    } catch (error) {
      if (error instanceof HttpError)
        throw new ToolError(
          `The test failed: ${sentence(error.message)} The saved settings are unchanged; the SMTP connection is fixed in the browser, in Settings, Email.`
        )
      throw error
    }
  },
})

export const emailTools = [updateEmailSettingsTool, sendTestEmailTool]
