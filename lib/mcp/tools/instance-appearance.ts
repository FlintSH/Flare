import * as z from 'zod'

import { setAuditTarget } from '@/lib/audit'
import { getConfig } from '@/lib/config'
import { FAVICON_POLICY } from '@/lib/customization/favicon'
import { removeFavicon, saveFavicon } from '@/lib/customization/favicon/server'
import { LOGO_POLICY } from '@/lib/customization/logo'
import {
  type AppearanceCommand,
  type AppearanceDocument,
  type CustomizationState,
  appearanceDocumentSchema,
  paletteSchema,
} from '@/lib/customization/schema'
import { type LastCheck, saveAppearance } from '@/lib/customization/store'
import { EMBED_LIMITS, EMBED_MODES } from '@/lib/embeds/schema'
import { EMBED_PLACEHOLDERS } from '@/lib/embeds/template'
import { HttpError } from '@/lib/http/errors'

import { compact } from '../results'
import { type ToolContext, ToolError, defineTool } from '../tool'
import { appearanceState, appearanceStateSchema } from './instance-views'
import { type ImageUse, imageRule, ownImage } from './own-image'
import { fileReference, sentence } from './shared'

/**
 * The appearance studio through MCP: a partial change to its draft, merged
 * on the server onto the draft (or the published document when there is no
 * draft) and validated by the studio's own schema; or one of its commands. A
 * logo is an image already in the account's library, copied into the document
 * as the studio's own upload does. The favicon is no part of the document: it
 * has an action of its own and is live at once, as in Settings. Appearance
 * packs stay in the browser.
 *
 * The stores take no account and check none, so, as `POST /api/customization`
 * does, the server asks for the catalog row's `appearance.manage` before
 * `run`. Each save asks again, and whether a chosen image may still be shown,
 * under the settings lock and before it writes.
 */

const ACTIONS = [
  'save',
  'publish',
  'restore',
  'discard',
  'reset_theme',
  'set_favicon',
] as const
const COMMAND = {
  save: 'save',
  publish: 'publish',
  restore: 'restore',
  discard: 'discard',
  reset_theme: 'reset-theme',
} as const satisfies Record<
  Exclude<(typeof ACTIONS)[number], 'set_favicon'>,
  AppearanceCommand['action']
>

const HIDDEN = 'private_image'
const logoUse = (shade: 'light' | 'dark') =>
  ({
    a: 'a logo',
    the: `the ${shade} logo`,
    policy: LOGO_POLICY,
    hiddenEffect: HIDDEN,
  }) satisfies ImageUse
const FAVICON = {
  a: 'a favicon',
  the: 'the favicon',
  policy: FAVICON_POLICY,
  hiddenEffect: HIDDEN,
} as const satisfies ImageUse

const imageFile = (what: string) =>
  fileReference
    .nullable()
    .optional()
    .describe(
      `${what}: an image among this account's files, by its ID, share URL or /user/name path. null removes it`
    )

const brand = appearanceDocumentSchema.shape.brand.shape
const theme = appearanceDocumentSchema.shape.theme.shape
const PLACEHOLDERS = EMBED_PLACEHOLDERS.map(({ key }) => `{{${key}}}`).join(
  ', '
)
const template = (limit: number, what: string) =>
  z
    .string()
    .max(limit)
    .optional()
    .describe(`${what}, up to ${limit} characters; may use ${PLACEHOLDERS}`)

export const appearanceInput = z.strictObject({
  action: z
    .enum(ACTIONS)
    .describe(
      'save: keep the change as a draft; publish: make the change, with the draft, live; restore: bring back the appearance live before the last publish; discard: drop the draft; reset_theme: put the studio theme and the classic colors back to Flare defaults and publish that at once, keeping the brand and sharing choices; set_favicon: use `favicon_file` as the browser tab icon, live at once'
    ),
  revision: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe(
      "The studio's `revision` from get_instance_settings, to have the call refused if the appearance changed since. Without it, the change goes onto the appearance as it is now"
    ),
  brand: z
    .strictObject({
      name: brand.name.optional(),
      tagline: brand.tagline.optional(),
      footer_text: brand.footerText.optional(),
      logo_light_file: imageFile('The logo on light backgrounds'),
      logo_dark_file: imageFile('The logo on dark backgrounds'),
    })
    .optional()
    .describe(
      `The instance name, tagline, footer text and logos. ${imageRule(logoUse('light'))}`
    ),
  theme: z
    .strictObject({
      enabled: theme.enabled
        .optional()
        .describe(
          'Use the studio theme; false leaves the classic theme in charge'
        ),
      default_mode: theme.defaultMode.optional(),
      light: paletteSchema
        .partial()
        .optional()
        .describe(
          'Light palette colors to change, by token, as #rrggbb, such as {"primary": "#4f46e5"}'
        ),
      dark: paletteSchema
        .partial()
        .optional()
        .describe('Dark palette colors to change'),
      radius: theme.radius
        .optional()
        .describe('Corner radius in rem, 0 to 1.5'),
      background: theme.background.optional(),
      font: theme.font.optional(),
    })
    .optional(),
  sharing: z
    .strictObject({
      default_style: z.enum(['minimal', 'framed', 'delivery']).optional(),
      show_uploader: z.boolean().optional(),
      show_agent: z
        .boolean()
        .optional()
        .describe(
          'Say "via AI agent" under the uploader of a file that came through MCP. It shows only while show_uploader is on'
        ),
      show_filename: z.boolean().optional(),
      show_size: z.boolean().optional(),
      show_expiry: z.boolean().optional(),
      show_footer: z
        .boolean()
        .nullable()
        .optional()
        .describe('null follows the credits footer setting'),
      image_fit: z.enum(['contain', 'cover']).optional(),
      embed_mode: z
        .enum(EMBED_MODES)
        .optional()
        .describe(
          'direct: chat apps show an image or video on its own where they can; rich: always the card'
        ),
      personal_embeds: z
        .boolean()
        .optional()
        .describe('Let accounts choose their own embed'),
      site_name_template: template(
        EMBED_LIMITS.siteName,
        'The small line above the title'
      ),
      author_template: template(EMBED_LIMITS.author, 'The author line'),
      title_template: template(EMBED_LIMITS.title, 'The title line'),
      description_template: template(
        EMBED_LIMITS.description,
        'The text under the title'
      ),
      embed_color: z
        .union([z.literal(''), z.string().regex(/^#[0-9a-fA-F]{6}$/)])
        .optional()
        .describe("#rrggbb, or an empty string for the app's accent"),
    })
    .optional()
    .describe('Share pages and link previews'),
  favicon_file: imageFile(
    `For \`set_favicon\`. The browser tab icon. ${imageRule(FAVICON)} It should be square`
  ),
})
type AppearanceInput = z.infer<typeof appearanceInput>

/** The studio document a save or publish sends: the base with the call's changes on top. */
export function mergeAppearance(
  base: AppearanceDocument,
  args: Pick<AppearanceInput, 'brand' | 'theme' | 'sharing'>,
  logos: { light?: string; dark?: string } = {}
): unknown {
  const b = args.brand ?? {}
  const t = args.theme ?? {}
  const s = args.sharing ?? {}
  // Each field by name, so nothing else a call carries can reach the
  // document.
  return {
    brand: {
      ...base.brand,
      ...compact({
        name: b.name,
        tagline: b.tagline,
        footerText: b.footer_text,
        logoLight: logos.light,
        logoDark: logos.dark,
      }),
    },
    theme: {
      ...base.theme,
      ...compact({
        enabled: t.enabled,
        defaultMode: t.default_mode,
        radius: t.radius,
        background: t.background,
        font: t.font,
      }),
      light: { ...base.theme.light, ...compact({ ...t.light }) },
      dark: { ...base.theme.dark, ...compact({ ...t.dark }) },
    },
    sharing: {
      ...base.sharing,
      ...compact({
        defaultStyle: s.default_style,
        showUploader: s.show_uploader,
        showAgent: s.show_agent,
        showFilename: s.show_filename,
        showSize: s.show_size,
        showExpiry: s.show_expiry,
        imageFit: s.image_fit,
        embedMode: s.embed_mode,
        personalEmbeds: s.personal_embeds,
        siteNameTemplate: s.site_name_template,
        authorTemplate: s.author_template,
        titleTemplate: s.title_template,
        descriptionTemplate: s.description_template,
        embedColor: s.embed_color,
      }),
      // null is a choice of its own here: follow the credits setting.
      ...(s.show_footer !== undefined && { showFooter: s.show_footer }),
    },
  }
}

const ARGUMENT_NAMES: Record<string, string> = {
  footerText: 'footer_text',
  defaultMode: 'default_mode',
  defaultStyle: 'default_style',
  showUploader: 'show_uploader',
  showAgent: 'show_agent',
  showFilename: 'show_filename',
  showSize: 'show_size',
  showExpiry: 'show_expiry',
  showFooter: 'show_footer',
  imageFit: 'image_fit',
  embedMode: 'embed_mode',
  personalEmbeds: 'personal_embeds',
  siteNameTemplate: 'site_name_template',
  authorTemplate: 'author_template',
  titleTemplate: 'title_template',
  descriptionTemplate: 'description_template',
  embedColor: 'embed_color',
}

/**
 * The logos a call names, as the studio saves them: a data URL, or '' for
 * none. Each comes with the file's last check, run as the change is saved.
 */
async function chosenLogos(
  context: ToolContext,
  brand: AppearanceInput['brand']
) {
  const checks: LastCheck[] = []
  const read = async (
    file: string | null | undefined,
    shade: 'light' | 'dark'
  ) => {
    if (typeof file !== 'string') return file === null ? '' : undefined
    context.requireEffect('image_file')
    const image = await ownImage(context, file, logoUse(shade))
    checks.push(image.stillShareable)
    return `data:${image.type};base64,${image.bytes.toString('base64')}`
  }
  return {
    light: await read(brand?.logo_light_file, 'light'),
    dark: await read(brand?.logo_dark_file, 'dark'),
    checks,
  }
}

/** Sets or removes the favicon, which has no draft and is live at once. */
async function setFavicon(context: ToolContext, file: string | null) {
  if (file === null) return removeFavicon(context.recheck)
  context.requireEffect('image_file')
  const { bytes, stillShareable } = await ownImage(context, file, FAVICON)
  await saveFavicon(bytes, async (tx) => {
    await stillShareable(tx)
    await context.recheck(tx)
  })
}

const updateInstanceAppearanceTool = defineTool({
  name: 'update_instance_appearance',
  description:
    "Change the appearance studio: the brand name, tagline, footer text and logos, the theme and its palettes, and how share pages and link previews look. `save` keeps a change as a draft and `publish` makes it live, merged onto the draft, or onto the live appearance when there is no draft; fields left out stay as they are. `restore` brings back the appearance live before the last publish, `discard` drops the draft, and `reset_theme` returns the theme and the classic colors to Flare defaults and publishes that. `set_favicon` changes the browser tab icon, live at once. A logo or favicon is an image already in this account's library; upload it first if it is not. Answers the studio's state, logos and favicon only as set or not.",
  input: appearanceInput,
  output: appearanceStateSchema.extend({
    action: z.enum(ACTIONS),
    favicon_set: z.boolean(),
  }),
  async run(args, context) {
    const changes = args.brand ?? args.theme ?? args.sharing
    const edits = args.action === 'save' || args.action === 'publish'
    if (!edits && changes)
      throw new ToolError(
        `\`${args.action}\` takes no changes. Use \`save\` or \`publish\` to change brand, theme or sharing.`
      )
    if ((args.action === 'set_favicon') !== (args.favicon_file !== undefined))
      throw new ToolError(
        '`favicon_file` goes with the action `set_favicon`: an image, or null to remove the favicon.'
      )
    if (args.action === 'set_favicon' && args.revision !== undefined)
      throw new ToolError(
        '`revision` is of the draft and what was published from it, which the favicon is not part of. Leave it out.'
      )
    if (args.action === 'save' && !changes)
      throw new ToolError(
        'Nothing to save. Give a change to brand, theme or sharing, or use `publish` to make the draft live.'
      )
    setAuditTarget({ type: 'appearance', name: args.action })
    const answer = async (state: CustomizationState) => ({
      structured: {
        action: args.action,
        // The row needs appearance.manage, which sees the draft.
        ...appearanceState(state, true),
        favicon_set: Boolean((await getConfig()).settings.appearance.favicon),
      },
    })
    if (args.action === 'set_favicon') {
      await setFavicon(context, args.favicon_file!)
      return answer((await getConfig()).settings.customization)
    }
    const state = (await getConfig()).settings.customization
    if (args.revision !== undefined && args.revision !== state.revision)
      throw stale(args.revision, state.revision)
    const revision = args.revision ?? state.revision

    const logos = await chosenLogos(context, args.brand)
    let command: AppearanceCommand
    if (edits) {
      const merged = appearanceDocumentSchema.safeParse(
        mergeAppearance(state.draft ?? state.published, args, logos)
      )
      if (!merged.success) {
        const [issue] = merged.error.issues
        const [section, key] = issue.path.map(String)
        throw new ToolError(
          `Nothing was saved: \`${section}.${ARGUMENT_NAMES[key] ?? key}\`: ${issue.message}`
        )
      }
      command = {
        action: args.action as 'save',
        revision,
        document: merged.data,
      }
    } else
      command = {
        action: COMMAND[args.action] as 'discard',
        revision,
      }

    let saved: CustomizationState
    try {
      saved = await saveAppearance(command, async (tx) => {
        // react-doctor-disable-next-line react-doctor/async-await-in-loop -- one transaction runs one query at a time
        for (const check of logos.checks) await check(tx)
        await context.recheck(tx)
      })
    } catch (error) {
      if (error instanceof ToolError) throw error
      if (error instanceof HttpError && error.status === 409)
        throw stale(
          revision,
          (await getConfig()).settings.customization.revision,
          args.revision === undefined
        )
      if (error instanceof HttpError)
        throw new ToolError(`Nothing was saved: ${sentence(error.message)}`)
      throw error
    }
    return answer(saved)
  },
})

const stale = (revision: number, now: number, raced = false) =>
  new ToolError(
    raced
      ? `Nothing was saved: the appearance changed while this call ran (it is now at revision ${now}). Call again.`
      : `Nothing was saved: the appearance changed after revision ${revision}; it is now at revision ${now}. Call get_instance_settings with \`sections: ["appearance"]\` to see it as it is, then call again with that revision.`
  )

export const appearanceTool = updateInstanceAppearanceTool
