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

interface PlaceRule extends Omit<Place, 'off'> {
  allowed: (user: Subject) => boolean
  /** When given and false, the feature is switched off for the instance. */
  feature?: keyof InstanceFeatures
  /** Where an administrator turns a switched-off feature on, and who may. */
  turnOn?: { where: string; href: string; allowed: (user: Subject) => boolean }
  /**
   * The place that lists it. Its name and words find that place, which is the
   * only row; it gets one of its own only as a feature that is switched off.
   */
  partOf?: string
}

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

interface PlaceSpec extends Omit<Place, 'id' | 'off'> {
  allowed?: AccessRule
  feature?: keyof InstanceFeatures
  turnOn?: { where: string; href: string; allowed: AccessRule }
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

const page = (href: string, where = 'Admin') => ({
  where,
  href,
  group: 'Pages' as const,
})

/** A section or card in Profile. */
const inProfile = (
  name: string,
  anchor?: string,
  section = name.toLowerCase()
) => ({
  where: anchor ? `Profile › ${name}` : 'Profile',
  href: `/dashboard/profile?section=${section}${anchor ? `#${anchor}` : ''}`,
  group: 'Your settings' as const,
})

/** A section of Settings, or a card in it. */
const inSettings = (name: string, anchor?: string) => ({
  where: `Settings › ${name}`,
  href: `/dashboard/settings?section=${name.toLowerCase()}${anchor ? `#${anchor}` : ''}`,
  group: 'Instance settings' as const,
  allowed: 'settings.read' as const,
})

const PLACE_SPECS: Record<string, PlaceSpec> = {
  // Pages
  files: {
    title: 'Files',
    ...page('/dashboard', 'Your library'),
    keywords: ['library', 'home', 'uploads', 'folders', 'browse'],
    allowed: 'viewFiles',
  },
  upload: {
    title: 'Upload',
    ...page('/dashboard/upload', 'Send files'),
    keywords: ['send', 'add files', 'drop'],
    allowed: 'uploadFiles',
  },
  paste: {
    title: 'Paste',
    ...page('/dashboard/paste', 'Share text or code'),
    keywords: ['pastebin', 'snippet', 'code', 'text', 'gist'],
    allowed: 'createPaste',
  },
  links: {
    title: 'Links',
    ...page('/dashboard/urls', 'Short links'),
    keywords: ['shorten', 'short link', 'url', 'redirect', 'qr'],
    allowed: 'viewLinks',
  },
  profile: {
    title: 'Profile',
    ...page('/dashboard/profile?section=account', 'Your account'),
    keywords: ['account', 'me', 'preferences'],
  },
  users: {
    title: 'Users',
    ...page('/dashboard/users'),
    keywords: ['accounts', 'members', 'people'],
    allowed: 'users.read',
  },
  roles: {
    title: 'Roles',
    ...page('/dashboard/roles'),
    keywords: ['permissions', 'groups', 'access'],
    allowed: 'roles.manage',
  },
  audit: {
    title: 'Audit log',
    ...page('/dashboard/audit'),
    keywords: ['activity', 'history', 'logs', 'events'],
    allowed: 'audit.read',
  },
  settings: {
    title: 'Settings',
    ...page('/dashboard/settings?section=general'),
    keywords: ['instance', 'configuration', 'admin'],
    allowed: 'settings.read',
  },

  // Your settings, in the order Profile lists its sections
  identity: {
    title: 'Name, email and avatar',
    ...inProfile('Account', 'profile-identity'),
    keywords: ['username', 'name', 'email', 'avatar', 'photo', 'picture'],
    allowed: 'profile.update',
  },
  'vanity-url': {
    title: 'Vanity URL',
    ...inProfile('Account', 'vanity-url'),
    keywords: ['custom url', 'link name', 'url id'],
    allowed: 'profile.update',
  },
  'sign-in-security': {
    title: 'Two-factor and passkeys',
    ...inProfile('Security', 'sign-in-security'),
    keywords: [
      '2fa',
      'mfa',
      'authenticator',
      'totp',
      'passkey',
      'recovery codes',
      'security',
    ],
  },
  password: {
    title: 'Password',
    ...inProfile('Security', 'password'),
    keywords: ['change password', 'credentials'],
    allowed: 'profile.update',
  },
  sessions: {
    title: 'Active sessions',
    ...inProfile('Security', 'active-sessions'),
    keywords: ['devices', 'sign out everywhere', 'revoke'],
  },
  'login-history': {
    title: 'Login history',
    ...inProfile('Security', 'login-history'),
    keywords: ['sign-ins', 'logins'],
  },
  'upload-profiles': {
    title: 'Upload profiles',
    ...inProfile('Uploads', 'upload-profiles'),
    keywords: ['presets', 'recipes', 'saved upload settings'],
    allowed: 'uploadProfiles.manage',
  },
  // The Default is the first row of the profiles list: this opens its editor.
  'upload-defaults': {
    title: 'Default upload settings',
    ...inProfile('Uploads', 'upload-profiles'),
    intent: 'default',
    keywords: [
      'upload defaults',
      'default profile',
      'randomize',
      'random names',
      'default expiry',
      'expiration',
      'default access',
      'default visibility',
    ],
    allowed: 'uploadProfiles.manage',
  },
  // API tokens, screenshot tools and agents are one list, Connections, and
  // that is the name search gives it. The two below are parts of it.
  connections: {
    title: 'Connections',
    ...inProfile('Integrations', 'connections'),
    keywords: ['api tokens', 'token', 'api key', 'automation', 'scripts'],
    allowed: 'tokens.manage',
  },
  'screenshot-tools': {
    partOf: 'connections',
    title: 'Screenshot tools',
    ...inProfile('Integrations', 'connections'),
    keywords: [
      ...UPLOADER_CLIENT_IDS,
      'script',
      'uploader',
      'config',
      'upload token',
    ],
    allowed: 'uploaderTools',
  },
  agents: {
    partOf: 'connections',
    title: 'AI agents',
    ...inProfile('Integrations', 'connections'),
    keywords: ['mcp', 'claude', 'chatgpt', 'assistant', 'ai', 'connect'],
    allowed: 'tokens.manage',
    feature: 'agents',
    turnOn: {
      where: 'Settings › Access',
      href: '/dashboard/settings?section=access#mcp-server',
      allowed: 'settings.security',
    },
  },
  webhooks: {
    title: 'Webhooks',
    ...inProfile('Integrations', 'webhooks'),
    keywords: ['notifications', 'events', 'callbacks'],
    allowed: 'webhooks.manage',
  },
  embeds: {
    title: 'Embeds',
    ...inProfile('Embeds'),
    keywords: ['discord', 'preview', 'open graph', 'og', 'unfurl', 'card'],
    allowed: 'files.share',
  },
  'my-invites': {
    title: 'Invites',
    ...inProfile('Invites'),
    keywords: ['invite', 'invitation', 'join', 'friend'],
    allowed: (user) =>
      hasPermission(user, 'invites.create') && !invitesInUsers(user),
  },
  'storage-use': {
    title: 'Storage used',
    ...inProfile('Your data', 'storage', 'data'),
    keywords: ['quota', 'space', 'usage', 'disk'],
  },
  export: {
    title: 'Export your data',
    ...inProfile('Your data', 'export', 'data'),
    keywords: ['download everything', 'backup', 'takeout', 'zip'],
    allowed: 'exportAccount',
  },
  'delete-account': {
    title: 'Delete your account',
    ...inProfile('Your data', 'delete-account', 'data'),
    keywords: ['remove account', 'close account'],
    allowed: 'profile.update',
  },
  'manage-tags': {
    title: 'Tags',
    where: 'Files › Tags',
    href: '/dashboard',
    opens: 'tags',
    group: 'Your settings',
    keywords: ['labels', 'auto tag', 'rules', 'tag rules'],
    allowed: (user) =>
      allows(user, 'viewFiles') && hasPermission(user, 'tags.manage'),
  },

  // Instance settings
  invites: {
    title: 'Invites',
    where: 'Users',
    href: '/dashboard/users?tab=invites',
    group: 'Instance settings',
    keywords: ['invite', 'invitation', 'join', 'invite links'],
    allowed: invitesInUsers,
  },
  ocr: {
    title: 'Image search',
    ...inSettings('General', 'image-search'),
    keywords: ['ocr', 'text in images', 'extract text'],
  },
  credits: {
    title: 'Credits footer',
    ...inSettings('General', 'credits'),
    keywords: ['footer', 'github link'],
  },
  version: {
    title: 'Version and updates',
    ...inSettings('General', 'instance-information'),
    keywords: ['update', 'release', 'about', 'version'],
  },
  registration: {
    title: 'Registration',
    ...inSettings('Access', 'registration'),
    keywords: ['sign up', 'signups', 'open registration', 'new accounts'],
  },
  'invite-rules': {
    title: 'Who can invite',
    ...inSettings('Access', 'invites'),
    keywords: ['invite limits', 'everyone can invite'],
  },
  sso: {
    title: 'Single sign-on',
    ...inSettings('Access', 'single-sign-on'),
    keywords: ['sso', 'oidc', 'oauth', 'openid', 'authentik', 'keycloak'],
  },
  mcp: {
    title: 'MCP server',
    ...inSettings('Access', 'mcp-server'),
    keywords: ['agents', 'ai', 'mcp', 'claude'],
  },
  'file-storage': {
    title: 'File storage',
    ...inSettings('Storage', 'file-storage'),
    keywords: ['s3', 'bucket', 'local', 'max upload size', 'limit'],
  },
  quotas: {
    title: 'Storage quotas',
    ...inSettings('Storage', 'storage-quotas'),
    keywords: ['quota', 'limits', 'space'],
  },
  appearance: {
    title: 'Branding and themes',
    ...inSettings('Appearance'),
    keywords: [
      'brand',
      'logo',
      'theme',
      'colors',
      'name',
      'share page',
      'embeds',
      'studio',
    ],
  },
  'custom-css': {
    title: 'Custom CSS and head HTML',
    ...inSettings('Appearance', 'advanced-styles'),
    keywords: ['css', 'html', 'styles', 'analytics'],
  },
  email: {
    title: 'Email',
    ...inSettings('Email'),
    keywords: ['smtp', 'mail', 'password reset', 'verification', 'recovery'],
  },
}

export const PLACES: readonly PlaceRule[] = Object.entries(PLACE_SPECS).map(
  ([id, { allowed, turnOn, ...spec }]) => ({
    id,
    ...spec,
    allowed: (user) => satisfies(user, allowed),
    ...(turnOn && {
      turnOn: { ...turnOn, allowed: (user) => satisfies(user, turnOn.allowed) },
    }),
  })
)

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
      if (!allowed(user)) return []
      if (feature && !features[feature])
        return turnOn?.allowed(user)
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
    const words = parts.get(place.id)
    return words ? { ...place, keywords: [...place.keywords, ...words] } : place
  })
}

/** Lowercased words without accents, for matching typed text. */
export function normalizeQuery(text: string) {
  return text
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
}

/** The section a setting is in ("Profile › Security" is in Security). */
function sectionOf(place: Place) {
  const trail = place.where.split('›')
  return place.group !== 'Pages' && trail.length > 1
    ? normalizeQuery(trail[trail.length - 1])
    : ''
}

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
  const words = [
    ...title.split(' '),
    ...keywords,
    // A page says what it's for where a setting says where it is.
    ...(place.group === 'Pages' ? [normalizeQuery(place.where)] : []),
  ]
  if (words.some((word) => word.startsWith(query))) return 2
  if (
    title.includes(query) ||
    keywords.some((keyword) => keyword.includes(query)) ||
    sectionOf(place)
      .split(' ')
      .some((word) => word && word.startsWith(query))
  )
    return 1
  return 0
}

/** Where a place leads: two names for one card are one answer. */
const destination = (place: Place) => `${place.href}\n${place.opens ?? ''}`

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
      const leadsTo = destination(place)
      if (listed.has(leadsTo)) return false
      listed.add(leadsTo)
      return true
    })
    .slice(0, limit)
    .map(({ place }) => place)
}
