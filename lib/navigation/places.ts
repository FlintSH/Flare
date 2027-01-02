/**
 * Every page and setting Find can take you to, by its own name and the words
 * people use for it. Each place says what it needs, using the same rules as
 * the page that holds it, so Find never offers a door that won't open.
 * Browser-safe.
 */
import {
  ACTION_PERMISSIONS,
  type Action,
  allows,
} from '@/lib/permissions/actions'
import {
  type Permission,
  type PermissionSubject,
  hasPermission,
} from '@/lib/permissions/catalog'
import { UPLOADER_CLIENT_IDS } from '@/lib/uploads/uploader-clients/catalog'

import type { NewIntent } from '@/hooks/use-new-intent'

/** Instance switches that decide whether a feature exists at all. */
export interface InstanceFeatures {
  /** The MCP server, which agents connect to. */
  agents: boolean
}

export type PlaceGroup = 'Pages' | 'Your settings' | 'Instance settings'

export interface Place {
  id: string
  title: string
  /** Where it lives, read as a trail ("Profile › Uploads"). */
  where: string
  href: string
  group: PlaceGroup
  /** Other words that should find it. */
  keywords: readonly string[]
  /** A feature the instance has switched off: shown to administrators only, with where to turn it on. */
  off?: string
  /** A dialog Find opens in place instead of going to `href`. */
  opens?: 'tags'
  /** The form `href` is asked to open, when the place is one row of a list. */
  intent?: NewIntent
}

type Subject = PermissionSubject | null | undefined

export type AccessRule<S extends Subject = Subject> =
  Permission | Action | ((user: S) => boolean)

export function satisfies<S extends Subject>(
  user: S,
  rule?: AccessRule<S>
): boolean {
  if (!rule) return true
  if (typeof rule === 'function') return rule(user)
  return Object.hasOwn(ACTION_PERMISSIONS, rule)
    ? allows(user, rule as Action)
    : hasPermission(user, rule as Permission)
}

interface PlaceRule extends Omit<Place, 'off'> {
  allowed?: AccessRule
  /** When given and false, the feature is switched off for the instance. */
  feature?: keyof InstanceFeatures
  /** Where an administrator turns a switched-off feature on, and who may. */
  turnOn?: { where: string; href: string; allowed: AccessRule }
  /**
   * The place that lists it. Its name and words find that place, which is the
   * only row; it gets one of its own only as a feature that is switched off.
   */
  partOf?: string
}

/**
 * Whoever can open Users › Invites manages invites there, their own included,
 * so Profile has no Invites section for them.
 */
const invitesInUsers = (user: Subject) =>
  hasPermission(user, 'users.read') &&
  (hasPermission(user, 'invites.create') ||
    hasPermission(user, 'invites.manage'))

const words = (csv: string) => (csv ? csv.split(', ') : [])

const pageRow = (row: string): PlaceRule => {
  const [id, title, href, kw, allowed, where = 'Admin'] = row.split('|')
  return {
    id,
    title,
    where,
    href,
    group: 'Pages',
    keywords: words(kw),
    ...(allowed && { allowed: allowed as AccessRule }),
  }
}

const profileRow = (row: string, extra?: Partial<PlaceRule>): PlaceRule => {
  const [id, title, name, kw, allowed, anchorSpec, section] = row.split('|')
  const anchor = anchorSpec === '-' ? null : anchorSpec || id
  return {
    id,
    title,
    where: anchor ? `Profile › ${name}` : 'Profile',
    href: `/dashboard/profile?section=${section || name.toLowerCase()}${anchor ? `#${anchor}` : ''}`,
    group: 'Your settings',
    keywords: words(kw),
    ...(allowed && { allowed: allowed as AccessRule }),
    ...extra,
  }
}

const settingRow = (row: string): PlaceRule => {
  const [id, title, name, kw, anchorSpec] = row.split('|')
  const anchor = anchorSpec === '-' ? null : anchorSpec || id
  return {
    id,
    title,
    where: `Settings › ${name}`,
    href: `/dashboard/settings?section=${name.toLowerCase()}${anchor ? `#${anchor}` : ''}`,
    group: 'Instance settings',
    allowed: 'settings.read',
    keywords: words(kw),
  }
}

export const PLACES: readonly PlaceRule[] = [
  // Pages: id|title|href|keywords|allowed|where
  ...[
    'files|Files|/dashboard|library, home, uploads, folders, browse|viewFiles|Your library',
    'upload|Upload|/dashboard/upload|send, add files, drop|uploadFiles|Send files',
    'paste|Paste|/dashboard/paste|pastebin, snippet, code, text, gist|createPaste|Share text or code',
    'links|Links|/dashboard/urls|shorten, short link, url, redirect, qr|viewLinks|Short links',
    'profile|Profile|/dashboard/profile?section=account|account, me, preferences||Your account',
    'users|Users|/dashboard/users|accounts, members, people|users.read',
    'roles|Roles|/dashboard/roles|permissions, groups, access|roles.manage',
    'audit|Audit log|/dashboard/audit|activity, history, logs, events|audit.read',
    'settings|Settings|/dashboard/settings?section=general|instance, configuration, admin|settings.read',
  ].map(pageRow),

  // Your settings (in Profile order): id|title|name|keywords|allowed|anchor|section
  ...[
    'identity|Name, email and avatar|Account|username, name, email, avatar, photo, picture|profile.update|profile-identity',
    'vanity-url|Vanity URL|Account|custom url, link name, url id|profile.update',
    'sign-in-security|Two-factor and passkeys|Security|2fa, mfa, authenticator, totp, passkey, recovery codes, security',
    'password|Password|Security|change password, credentials|profile.update',
    'sessions|Active sessions|Security|devices, sign out everywhere, revoke||active-sessions',
    'login-history|Login history|Security|sign-ins, logins',
    'upload-profiles|Upload profiles|Uploads|presets, recipes, saved upload settings|uploadProfiles.manage',
  ].map((row) => profileRow(row)),
  // The Default is the first row of the profiles list: this opens its editor.
  profileRow(
    'upload-defaults|Default upload settings|Uploads|upload defaults, default profile, randomize, random names, default expiry, expiration, default access, default visibility|uploadProfiles.manage|upload-profiles',
    { intent: 'default' }
  ),
  profileRow(
    'upload-location|Location removal|Uploads|gps, exif, metadata, coordinates, privacy, photos|files.upload'
  ),
  // API tokens, screenshot tools and agents are one list, Connections; the next two are parts of it.
  profileRow(
    'connections|Connections|Integrations|api tokens, token, api key, automation, scripts|tokens.manage'
  ),
  profileRow(
    'screenshot-tools|Screenshot tools|Integrations||uploaderTools|connections',
    {
      partOf: 'connections',
      keywords: [
        ...UPLOADER_CLIENT_IDS,
        'script',
        'uploader',
        'config',
        'upload token',
      ],
    }
  ),
  profileRow(
    'agents|AI agents|Integrations|mcp, claude, chatgpt, assistant, ai, connect|tokens.manage|connections',
    {
      partOf: 'connections',
      feature: 'agents',
      turnOn: {
        where: 'Settings › Access',
        href: '/dashboard/settings?section=access#mcp-server',
        allowed: 'settings.security',
      },
    }
  ),
  profileRow(
    'webhooks|Webhooks|Integrations|notifications, events, callbacks|webhooks.manage'
  ),
  profileRow(
    'embeds|Embeds|Embeds|discord, preview, open graph, og, unfurl, card|files.share|-'
  ),
  profileRow('my-invites|Invites|Invites|invite, invitation, join, friend||-', {
    allowed: (user) =>
      hasPermission(user, 'invites.create') && !invitesInUsers(user),
  }),
  ...[
    'storage-use|Storage used|Your data|quota, space, usage, disk||storage|data',
    'export|Export your data|Your data|download everything, backup, takeout, zip|exportAccount||data',
    'delete-account|Delete your account|Your data|remove account, close account|profile.update||data',
  ].map((row) => profileRow(row)),
  {
    id: 'manage-tags',
    title: 'Tags',
    where: 'Files › Tags',
    href: '/dashboard',
    opens: 'tags',
    group: 'Your settings',
    keywords: words('labels, auto tag, rules, tag rules'),
    allowed: (user) =>
      allows(user, 'viewFiles') && hasPermission(user, 'tags.manage'),
  },

  // Instance settings: id|title|section|keywords|anchor
  {
    id: 'invites',
    title: 'Invites',
    where: 'Users',
    href: '/dashboard/users?tab=invites',
    group: 'Instance settings',
    keywords: words('invite, invitation, join, invite links'),
    allowed: invitesInUsers,
  },
  ...[
    'ocr|Image search|General|ocr, text in images, extract text|image-search',
    'credits|Credits footer|General|footer, github link',
    'version|Version and updates|General|update, release, about, version|instance-information',
    'registration|Registration|Access|sign up, signups, open registration, new accounts',
    'invite-rules|Who can invite|Access|invite limits, everyone can invite|invites',
    'sso|Single sign-on|Access|sso, oidc, oauth, openid, authentik, keycloak|single-sign-on',
    'mcp|MCP server|Access|agents, ai, mcp, claude|mcp-server',
    'file-storage|File storage|Storage|s3, bucket, local, max upload size, limit',
    'quotas|Storage quotas|Storage|quota, limits, space|storage-quotas',
    'appearance|Branding and themes|Appearance|brand, logo, theme, colors, name, share page, embeds, studio|-',
    'custom-css|Custom CSS and head HTML|Appearance|css, html, styles, analytics|advanced-styles',
    'email|Email|Email|smtp, mail, password reset, verification, recovery|-',
  ].map(settingRow),
]

/**
 * The places this person can open. A place whose feature the instance has
 * switched off is left out, except for people who can switch it on: they get
 * it pointing at that switch. What is part of another place adds its name
 * and words to that one.
 */
export function placesFor(user: Subject, features: InstanceFeatures): Place[] {
  const parts = new Map<string, string[]>()
  const places = PLACES.flatMap(
    ({ allowed, feature, turnOn, partOf, ...place }): Place[] => {
      if (!satisfies(user, allowed)) return []
      if (feature && !features[feature])
        return turnOn && satisfies(user, turnOn.allowed)
          ? [{ ...place, href: turnOn.href, off: turnOn.where }]
          : []
      if (!partOf) return [place]
      parts.set(partOf, [
        ...(parts.get(partOf) ?? []),
        place.title,
        ...place.title.split(' '),
        ...place.keywords,
      ])
      return []
    }
  )
  return places.map((place) => {
    const extra = parts.get(place.id)
    return extra ? { ...place, keywords: [...place.keywords, ...extra] } : place
  })
}

/** Lowercased words without accents, for matching typed text. */
export const normalizeQuery = (text: string) =>
  text
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()

/**
 * How well a place answers the query: 3 for its title starting with it, 2
 * for a word of the title or a keyword starting with it, 1 for containing
 * it or for being in a section named by it, 0 for no match. A page's name
 * finds the page, not every setting on it.
 */
function placeScore(place: Place, query: string) {
  const title = normalizeQuery(place.title)
  if (title.startsWith(query)) return 3
  const keywords = place.keywords.map(normalizeQuery)
  const starts = [
    ...title.split(' '),
    ...keywords,
    // A page says what it's for where a setting says where it is.
    ...(place.group === 'Pages' ? [normalizeQuery(place.where)] : []),
  ]
  if (starts.some((word) => word.startsWith(query))) return 2
  const trail = place.where.split('›')
  const section =
    place.group !== 'Pages' && trail.length > 1
      ? normalizeQuery(trail.at(-1)!)
      : ''
  return title.includes(query) ||
    keywords.some((keyword) => keyword.includes(query)) ||
    section.split(' ').some((word) => word && word.startsWith(query))
    ? 1
    : 0
}

/**
 * The places that answer the query, best first, at most `limit`. Of several
 * that lead to the same card, only the best match is listed.
 */
export function matchPlaces(places: readonly Place[], text: string, limit = 6) {
  const query = normalizeQuery(text)
  if (!query) return []
  const listed = new Set<string>()
  return places
    .map((place) => ({ place, score: placeScore(place, query) }))
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score)
    .filter(({ place }) => {
      const leadsTo = `${place.href}\n${place.opens ?? ''}`
      if (listed.has(leadsTo)) return false
      listed.add(leadsTo)
      return true
    })
    .slice(0, limit)
    .map(({ place }) => place)
}
