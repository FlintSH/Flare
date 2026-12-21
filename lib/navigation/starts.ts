/**
 * What Find can start, by the words people ask with ("new token", "create api
 * key", "add webhook"). Each belongs to a place and is offered only where
 * that place is, plus whatever making the thing needs, so Find never starts
 * a form that won't open. Browser-safe.
 */
import { allows } from '@/lib/permissions/actions'
import {
  type PermissionSubject,
  hasPermission,
} from '@/lib/permissions/catalog'
import {
  type Access,
  ROLE_DEFAULTS,
  canManageRole,
} from '@/lib/permissions/policy'
import {
  UPLOADER_CLIENT_IDS,
  uploaderClientCatalog,
} from '@/lib/uploads/uploader-clients/catalog'

import { type NewIntent, newIntentHref } from '@/hooks/use-new-intent'

import {
  type InstanceFeatures,
  type Place,
  matchPlaces,
  normalizeQuery,
} from './places'

export interface Start {
  id: string
  title: string
  /** The place it belongs to. None for what Find does without leaving. */
  place?: string
  /** Where its form opens, read as a trail. None when it only opens a page. */
  where?: string
  /** Where it goes: its place, asked to open the form. */
  href?: string
  /** A dialog Find opens in place instead of going to `href`. */
  opens?: 'tags'
  /** Words that ask for it. */
  verbs: readonly string[]
  /** What it makes, in the words people use. */
  keywords: readonly string[]
}

/** Roles count too: a new role has to rank below one of yours. */
type Subject = (PermissionSubject & Partial<Access>) | null | undefined

interface StartRule extends Omit<Start, 'place' | 'where' | 'href'> {
  /** The places it can belong to: the first this person has. */
  places?: readonly string[]
  /** The form the place opens. Without one, the start only opens its page. */
  intent?: NewIntent
  /** What making it needs on top of opening its place. */
  allowed?: (user: Subject) => boolean
  /** A feature of the instance it needs switched on. */
  feature?: keyof InstanceFeatures
}

const MAKE = ['new', 'create', 'add', 'make'] as const

/** A role as the editor starts one, which is what creating one is judged by. */
const NEW_ROLE = { position: ROLE_DEFAULTS.position, permissions: [] }

const STARTS: readonly StartRule[] = [
  {
    id: 'upload',
    title: 'Upload files',
    places: ['upload'],
    verbs: ['upload', ...MAKE],
    keywords: ['files', 'upload'],
  },
  {
    id: 'paste',
    title: 'New paste',
    places: ['paste'],
    verbs: MAKE,
    keywords: ['paste', 'snippet', 'text', 'code', 'gist'],
  },
  {
    id: 'shorten',
    title: 'Shorten a link',
    places: ['links'],
    verbs: ['shorten', ...MAKE],
    keywords: ['link', 'short link', 'url', 'short url', 'redirect'],
    allowed: (user) => hasPermission(user, 'links.create'),
  },
  {
    id: 'new-folder',
    title: 'New folder',
    places: ['files'],
    intent: 'folder',
    verbs: MAKE,
    keywords: ['folder', 'directory'],
    allowed: (user) => allows(user, 'manageFolders'),
  },
  {
    id: 'new-tag',
    title: 'New tag',
    places: ['manage-tags'],
    opens: 'tags',
    verbs: MAKE,
    keywords: ['tag', 'label', 'tag rule', 'auto tag'],
  },
  // The three kinds of connection, which one dialog on the Connections card
  // starts: "new connection" asks for all of them.
  {
    id: 'new-token',
    title: 'New API token',
    places: ['connections'],
    intent: 'token',
    verbs: [...MAKE, 'generate'],
    keywords: [
      'token',
      'api token',
      'api key',
      'key',
      'access token',
      'connection',
    ],
  },
  {
    id: 'connect-tool',
    title: 'Connect a screenshot tool',
    places: ['connections'],
    intent: 'tool',
    verbs: ['connect', 'set up', 'setup', 'install', ...MAKE],
    keywords: [
      'screenshot tool',
      'tool',
      'sharex',
      'itake',
      'flameshot',
      'spectacle',
      'bash script',
      'uploader',
      'connection',
    ],
    allowed: (user) => allows(user, 'uploaderTools'),
  },
  {
    id: 'connect-agent',
    title: 'Connect an AI agent',
    places: ['connections'],
    intent: 'agent',
    feature: 'agents',
    verbs: ['connect', 'set up', 'setup', ...MAKE],
    keywords: [
      'ai agent',
      'agent',
      'mcp',
      'claude',
      'chatgpt',
      'assistant',
      'connection',
    ],
  },
  {
    id: 'new-profile',
    title: 'New upload profile',
    places: ['upload-profiles'],
    intent: 'profile',
    verbs: MAKE,
    keywords: ['upload profile', 'profile', 'preset', 'upload preset'],
  },
  {
    id: 'new-webhook',
    title: 'New webhook',
    places: ['webhooks'],
    intent: 'webhook',
    verbs: MAKE,
    keywords: ['webhook', 'hook', 'callback'],
  },
  {
    id: 'invite',
    title: 'Invite someone',
    // Users › Invites for whoever manages invites there, Profile otherwise.
    places: ['invites', 'my-invites'],
    intent: 'invite',
    verbs: ['invite', ...MAKE],
    keywords: [
      'invite',
      'invite link',
      'invitation',
      'someone',
      'friend',
      'person',
      'people',
    ],
    allowed: (user) => hasPermission(user, 'invites.create'),
  },
  {
    id: 'new-user',
    title: 'New user',
    places: ['users'],
    intent: 'user',
    verbs: MAKE,
    keywords: ['user', 'account', 'member'],
    allowed: (user) => hasPermission(user, 'users.create'),
  },
  {
    id: 'new-role',
    title: 'New role',
    places: ['roles'],
    intent: 'role',
    verbs: MAKE,
    keywords: ['role', 'permission group', 'group'],
    allowed: (user) =>
      canManageRole(
        { roles: user?.roles ?? [], permissions: user?.permissions ?? [] },
        NEW_ROLE
      ),
  },
  // Find saves the other theme itself and names the row for it.
  {
    id: 'theme',
    title: 'Switch theme',
    verbs: ['switch to', 'switch', 'change'],
    keywords: [
      'theme',
      'dark mode',
      'light mode',
      'dark theme',
      'light theme',
      'appearance',
      'colors',
    ],
    allowed: (user) => hasPermission(user, 'appearance.personal'),
  },
]

/** The page and section a place's form opens in. */
function trailOf(place: Place) {
  if (place.group === 'Pages') return place.title
  // A setting that is a whole section ("Invites" in Profile) is its own trail.
  return place.where.includes('›')
    ? place.where
    : `${place.where} › ${place.title}`
}

/**
 * What this person can start, given the places they can open (`placesFor`).
 * A place or a feature the instance has switched off has nothing to start.
 */
export function startsFor(
  user: Subject,
  places: readonly Place[],
  features: InstanceFeatures
): Start[] {
  const open = new Map(
    places.filter((place) => !place.off).map((place) => [place.id, place])
  )
  return STARTS.flatMap(
    ({ allowed, feature, places: owners, intent, ...start }): Start[] => {
      if (allowed && !allowed(user)) return []
      if (feature && !features[feature]) return []
      if (!owners) return [start]
      const place = owners.flatMap((id) => open.get(id) ?? [])[0]
      if (!place) return []
      const opensForm = Boolean(intent ?? start.opens)
      return [
        {
          ...start,
          place: place.id,
          ...(opensForm && { where: trailOf(place) }),
          href: intent ? newIntentHref(place.href, intent) : place.href,
        },
      ]
    }
  )
}

/** Words between the asking and the thing: "create a new token". */
const FILLER = new Set(['a', 'an', 'the', 'my', 'new'])

/** What follows the verb that asks for it, or null when none of them leads. */
function afterVerb(start: Start, query: string) {
  const verb = start.verbs
    .filter((word) => query === word || query.startsWith(`${word} `))
    // "set up" before "set", "switch to" before "switch".
    .sort((a, b) => b.length - a.length)[0]
  if (verb === undefined) return null
  const rest = query.slice(verb.length).trim().split(' ')
  while (rest.length && FILLER.has(rest[0])) rest.shift()
  return rest.join(' ')
}

export interface StartMatch {
  start: Start
  /**
   * The words ask to start it ("new token", "invite"), rather than only
   * naming the thing ("token"), which its place answers first.
   */
  asked: boolean
}

/** Once a tool is named, the result and its dialog agree on which one. */
function toolStart(start: Start, words: string): Start {
  const tool = UPLOADER_CLIENT_IDS.find(
    (id) => id === words || (id === 'bash' && words === 'bash script')
  )
  if (!tool || !start.href) return start
  return {
    ...start,
    title:
      tool === 'bash'
        ? 'Connect a Bash script'
        : `Connect ${uploaderClientCatalog[tool].label}`,
    href: newIntentHref(start.href, tool),
  }
}

/** The fewest letters that name a thing: one letter names too many. */
const NAMED_FROM = 2

/**
 * The starts the words mean: the ones asked for first, and of those the ones
 * whose own name is being typed. A verb asks for everything it can start,
 * and what follows it narrows that down.
 */
export function matchStarts(
  starts: readonly Start[],
  text: string
): StartMatch[] {
  const query = normalizeQuery(text)
  if (!query) return []
  return starts
    .flatMap((start, index) => {
      // "tokens" names a token too.
      const named = (words: string) =>
        start.keywords.some(
          (keyword) =>
            keyword.startsWith(words) ||
            (words.endsWith('s') && keyword === words.slice(0, -1))
        )
      const rest = afterVerb(start, query)
      const asked = rest !== null && (!rest || named(rest))
      if (!asked && !(query.length >= NAMED_FROM && named(query))) return []
      const matched =
        start.id === 'connect-tool' ? toolStart(start, rest ?? query) : start
      const titled = normalizeQuery(matched.title).startsWith(query)
      return [
        { start: matched, asked, index, rank: asked ? (titled ? 2 : 1) : 0 },
      ]
    })
    .sort((a, b) => b.rank - a.rank || a.index - b.index)
    .map(({ start, asked }) => ({ start, asked }))
}

/** A row of the list: a place, or something to start. */
export type Listed =
  | { place: Place; start?: undefined }
  | {
      start: Start
      place?: undefined
      /** Listed under its own place, whose row says where that is. */
      beneath: boolean
    }

/**
 * What typed words find among places and starts, in the order Find lists
 * them. Places keep their rank: a start that was only named sits beneath
 * its place, and one that was asked for follows the pages.
 */
export function listPlaces(
  places: readonly Place[],
  starts: readonly Start[],
  text: string
): { goTo: Listed[]; settings: Listed[] } {
  const matched = matchPlaces(places, text)
  const listed = new Set(matched.map((place) => place.id))
  const owned = (start: Start) => !!start.place && listed.has(start.place)
  const found = matchStarts(starts, text).filter(
    // Not a second row for a page already listed (upload, paste, shorten).
    ({ start }) => start.where || !owned(start)
  )
  const withStarts = (group: Place[]): Listed[] =>
    group.flatMap((place) => [
      { place },
      ...found
        .filter(({ start, asked }) => !asked && start.place === place.id)
        .map(({ start }) => ({ start, beneath: true })),
    ])
  return {
    goTo: [
      ...withStarts(matched.filter((place) => place.group === 'Pages')),
      ...found
        .filter(({ start, asked }) => asked || !owned(start))
        .map(({ start }) => ({ start, beneath: false })),
    ],
    settings: withStarts(matched.filter((place) => place.group !== 'Pages')),
  }
}

/**
 * Where a start goes from the address showing now. Files keeps its folder
 * and filters, so a new folder is made where you are.
 */
export function startHref(
  start: Start,
  at: { pathname: string; search: string }
) {
  if (!start.href) return undefined
  const [path, hash] = start.href.split('#')
  const [pathname, search = ''] = path.split('?')
  if (start.place !== 'files' || pathname !== at.pathname) return start.href
  const params = new URLSearchParams(at.search)
  for (const [key, value] of new URLSearchParams(search)) params.set(key, value)
  return `${pathname}?${params}${hash ? `#${hash}` : ''}`
}
