import * as z from 'zod'

import type { FlareConfig } from '@/lib/config'
import { redactSettings } from '@/lib/config/views'
import type {
  AppearanceDocument,
  CustomizationState,
} from '@/lib/customization/schema'
import { emailPolicyImpact } from '@/lib/email/admin'
import { getEmailSettingsView } from '@/lib/email/config'
import { everyoneCanInvite } from '@/lib/invites/service'

import { compact, snakeKeys } from '../results'

/**
 * How the instance tools show the settings: one reader for
 * `get_instance_settings` and for every tool that answers what it changed,
 * so an agent sees a section the same way wherever it reads it. A section
 * that holds a secret is built field by field and says only whether one is
 * saved, so a field added later is not shown by itself.
 */

/** The sections, in the order answers list them. */
export const SECTIONS = [
  'registrations',
  'storage',
  'credits',
  'ocr',
  'visual_search',
  'theme',
  'appearance',
  'email',
  'sign_in',
  'custom_code',
  'setup',
  'mcp',
] as const
export type Section = (typeof SECTIONS)[number]

/** Sections no tool can change: they are shown so an agent can explain the instance. */
export const READ_ONLY_SECTIONS = [
  'sign_in',
  'custom_code',
  'setup',
  'mcp',
] as const satisfies readonly Section[]

/**
 * A section or a studio document as an answer carries it. Its fields are the
 * settings' own under their argument names, so no schema repeats them.
 */
export const sectionSchema = z.record(z.string(), z.unknown())

export const settingsSectionsSchema = z.record(z.string(), sectionSchema)

export const appearanceStateSchema = z.object({
  revision: z.number(),
  published: sectionSchema,
  draft: sectionSchema.optional(),
  has_previous: z.boolean(),
  published_at: z.string().optional(),
})

const iso = (value: Date | string | null | undefined) =>
  value ? new Date(value).toISOString() : undefined

/** A studio document without its logo data, which says only whether each logo is set. */
export function documentView({ brand, theme, sharing }: AppearanceDocument) {
  return {
    brand: {
      name: brand.name,
      tagline: brand.tagline,
      footer_text: brand.footerText,
      logo_light_set: Boolean(brand.logoLight),
      logo_dark_set: Boolean(brand.logoDark),
    },
    theme: snakeKeys(theme),
    sharing: snakeKeys(sharing),
  }
}

/**
 * The studio's state. A draft is shown only to an account that may manage
 * appearance, as `GET /api/customization` does.
 */
export function appearanceState(state: CustomizationState, withDraft: boolean) {
  return compact({
    revision: state.revision,
    published: documentView(state.published),
    draft: withDraft && state.draft ? documentView(state.draft) : undefined,
    has_previous: Boolean(state.previous),
    published_at: iso(state.publishedAt),
  })
}

type EmailView = Awaited<ReturnType<typeof getEmailSettingsView>>

/** The email settings as Flare runs with them, environment included, without the password. */
export async function emailSection({
  config,
  passwordConfigured,
  managedFields,
}: EmailView) {
  const { smtp, verification } = config
  const impact = await emailPolicyImpact(config)
  return compact({
    enabled: config.enabled,
    sender: {
      from_name: config.fromName,
      from_address: config.fromAddress,
      reply_to: config.replyTo,
    },
    connection: {
      host: smtp.host,
      port: smtp.port,
      security: smtp.security,
      authentication: smtp.authentication,
      username: smtp.username,
      password_saved: passwordConfigured,
      ca_set: Boolean(smtp.ca),
    },
    public_url: config.publicUrl,
    recovery: snakeKeys(config.recovery),
    verification: compact(snakeKeys(verification)),
    changes: snakeKeys(config.changes),
    limits: snakeKeys(config.limits),
    branding: snakeKeys(config.branding),
    environment_managed: managedFields.length ? managedFields : undefined,
    policy_impact: snakeKeys(impact),
  })
}

/**
 * The asked-for sections of the settings. Everything is built from
 * `redactSettings(config)`; whether a secret is saved is read before that
 * and kept as a yes or no.
 */
export async function readSections(
  sections: readonly Section[],
  {
    config,
    appearanceDraft,
    email,
  }: {
    config: FlareConfig
    /** The account may manage appearance, so it sees the studio's draft. */
    appearanceDraft: boolean
    /** The email view, when the email section is asked for. */
    email?: EmailView
  }
) {
  const raw = config.settings
  const { settings } = redactSettings(config)
  const {
    registrations,
    storage,
    credits,
    ocr,
    visualSearch,
    oidc,
    setup,
    mcp,
  } = settings.general
  const wanted = new Set(sections)
  const answer: z.infer<typeof settingsSectionsSchema> = {}
  if (wanted.has('registrations'))
    answer.registrations = {
      enabled: registrations.enabled,
      disabled_message: registrations.disabledMessage,
      invite_limits: snakeKeys(registrations.inviteLimits),
      everyone_can_invite: await everyoneCanInvite(),
    }
  if (wanted.has('storage'))
    answer.storage = {
      provider: storage.provider,
      s3: compact({
        bucket: storage.s3.bucket,
        region: storage.s3.region,
        endpoint: storage.s3.endpoint || undefined,
        force_path_style: storage.s3.forcePathStyle,
        access_key_id_saved: Boolean(raw.general.storage.s3.accessKeyId),
        secret_access_key_saved: Boolean(
          raw.general.storage.s3.secretAccessKey
        ),
      }),
      quotas_enabled: storage.quotas.enabled,
      default_quota: { ...storage.quotas.default },
      max_upload_size: { ...storage.maxUploadSize },
      export_lifetime_hours: storage.exportLifetimeHours,
    }
  if (wanted.has('credits'))
    answer.credits = { show_footer: credits.showFooter }
  if (wanted.has('ocr')) answer.ocr = { enabled: ocr.enabled }
  if (wanted.has('visual_search'))
    answer.visual_search = { enabled: visualSearch.enabled }
  if (wanted.has('theme'))
    answer.theme = {
      classic_theme: settings.appearance.theme,
      classic_colors: { ...settings.appearance.customColors },
      favicon_set: Boolean(settings.appearance.favicon),
    }
  if (wanted.has('appearance'))
    answer.appearance = appearanceState(settings.customization, appearanceDraft)
  if (wanted.has('email') && email) answer.email = await emailSection(email)
  if (wanted.has('sign_in'))
    answer.sign_in = {
      oidc_enabled: oidc.enabled,
      issuer: oidc.issuer,
      client_id: oidc.clientId,
      client_secret_saved: Boolean(raw.general.oidc.clientSecret),
      button_text: oidc.buttonText,
      auto_provision: oidc.autoProvision,
      require_email_verified: oidc.requireEmailVerified,
      enforce_sso: oidc.enforceSso,
    }
  // Head HTML can hold scripts other administrators wrote, and no tool may
  // change either field, so only their presence is shown.
  if (wanted.has('custom_code'))
    answer.custom_code = {
      custom_css_set: Boolean(settings.advanced.customCSS.trim()),
      custom_head_set: Boolean(settings.advanced.customHead.trim()),
    }
  if (wanted.has('setup'))
    answer.setup = compact({
      completed: setup.completed,
      completed_at: iso(setup.completedAt),
    })
  if (wanted.has('mcp'))
    answer.mcp = { enabled: mcp.enabled, administration: mcp.administration }
  return answer
}
