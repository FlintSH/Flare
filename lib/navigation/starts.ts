/**
 * What Find can start, by the words people ask with ("new token", "create api
 * key", "add webhook"). Each belongs to a place and is offered only where
 * that place is, plus whatever making the thing needs, so Find never starts
 * a form that won't open. Browser-safe.
 */
import type { PermissionSubject } from '@/lib/permissions/catalog'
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
  type AccessRule,
  type InstanceFeatures,
  type Place,
  matchPlaces,
  normalizeQuery,
  satisfies,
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
  verbs: readonly string[]
  /** What it makes, in the words people use. */
  keywords: readonly string[]
}

/** Roles count too: a new role has to rank below one of yours. */
type Subject = (PermissionSubject & Partial<Access>) | null | undefined

interface StartRule extends Omit<
  Start,
  'id' | 'place' | 'where' | 'href' | 'verbs'
> {
  /** The places it can belong to: the first this person has. */
  places?: readonly string[]
  /** The form the place opens. Without one, the start only opens its page. */
  intent?: NewIntent
  verbs?: readonly string[]
  /** What making it needs on top of opening its place. */
  allowed?: AccessRule<Subject>
  /** A feature of the instance it needs switched on. */
  feature?: keyof InstanceFeatures
}

const MAKE = ['new', 'create', 'add', 'make'] as const
const TOOL_NAMES = UPLOADER_CLIENT_IDS.map((id) =>
  uploaderClientCatalog[id].label.toLowerCase()
)

/** A role as the editor starts one, which is what creating one is judged by. */
const NEW_ROLE = { position: ROLE_DEFAULTS.position, permissions: [] }

const startRow = (
  row: string,
  extra?: Partial<StartRule>
): [string, StartRule] => {
  const [id, title, places, kw, intent, allowed] = row.split('|')
  return [
    id,
    {
      title,
      ...(places && { places: places.split(',') }),
      keywords: kw ? kw.split(', ') : [],
      ...(intent && { intent: intent as NewIntent }),
      ...(allowed && { allowed: allowed as AccessRule<Subject> }),
      ...extra,
    },
  ]
}

// id|title|places|keywords|intent|allowed
const STARTS: Record<string, StartRule> = Object.fromEntries([
  startRow('upload|Upload files|upload|files, upload', {
    verbs: ['upload', ...MAKE],
  }),
  startRow('paste|New paste|paste|paste, snippet, text, code, gist'),
  startRow(
    'shorten|Shorten a link|links|link, short link, url, short url, redirect||links.create',
    { verbs: ['shorten', ...MAKE] }
  ),
  startRow(
    'new-folder|New folder|files|folder, directory|folder|manageFolders'
  ),
  startRow('new-tag|New tag|manage-tags|tag, label, tag rule, auto tag', {
    opens: 'tags',
  }),
  // The three kinds of connection, which one dialog on Connections starts.
  startRow(
    'new-token|New API token|connections|token, api token, api key, key, access token, connection|token',
    { verbs: [...MAKE, 'generate'] }
  ),
  startRow(
    'connect-tool|Connect a screenshot tool|connections||tool|uploaderTools',
    {
      verbs: ['connect', 'set up', 'setup', 'install', ...MAKE],
      keywords: [
        'screenshot tool',
        'tool',
        ...TOOL_NAMES,
        'uploader',
        'connection',
      ],
    }
  ),
  startRow(
    'connect-agent|Connect an AI agent|connections|ai agent, agent, mcp, claude, chatgpt, assistant, connection|agent',
    { feature: 'agents', verbs: ['connect', 'set up', 'setup', ...MAKE] }
  ),
  startRow(
    'new-profile|New upload profile|upload-profiles|upload profile, profile, preset, upload preset|profile'
  ),
  startRow('new-webhook|New webhook|webhooks|webhook, hook, callback|webhook'),
  // Users › Invites for whoever manages invites there, Profile otherwise.
  startRow(
    'invite|Invite someone|invites,my-invites|invite, invite link, invitation, someone, friend, person, people|invite|invites.create',
    { verbs: ['invite', ...MAKE] }
  ),
  startRow('new-user|New user|users|user, account, member|user|users.create'),
  startRow('new-role|New role|roles|role, permission group, group|role', {
    allowed: (user) =>
      canManageRole(
        { roles: user?.roles ?? [], permissions: user?.permissions ?? [] },
        NEW_ROLE
      ),
  }),
  // Find saves the other theme itself and names the row for it.
  startRow(
    'theme|Switch theme||theme, dark mode, light mode, dark theme, light theme, appearance, colors||appearance.personal',
    { verbs: ['switch to', 'switch', 'change'] }
  ),
])

/** The page and section a place's form opens in. */
const trailOf = (place: Place) =>
  place.group === 'Pages'
    ? place.title
    : place.where.includes('›')
      ? place.where
      : `${place.where} › ${place.title}`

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
  return Object.entries(STARTS).flatMap(
    ([
      id,
      { allowed, feature, places: owners, intent, verbs = MAKE, ...rest },
    ]): Start[] => {
      if (!satisfies(user, allowed) || (feature && !features[feature]))
        return []
      const start: Start = { id, verbs, ...rest }
      if (!owners) return [start]
      const place = owners.map((ownerId) => open.get(ownerId)).find(Boolean)
      if (!place) return []
      return [
        {
          ...start,
          place: place.id,
          ...(Boolean(intent ?? start.opens) && { where: trailOf(place) }),
          href: intent ? newIntentHref(place.href, intent) : place.href,
        },
      ]
    }
  )
}

/** What follows the verb that asks for it, or null when none of them leads. */
function afterVerb(start: Start, query: string) {
  const verb = start.verbs
    .filter((word) => query === word || query.startsWith(`${word} `))
    // "set up" before "set", "switch to" before "switch".
    .sort((a, b) => b.length - a.length)[0]
  if (verb === undefined) return null
  return query
    .slice(verb.length)
    .trim()
    .replace(/^(?:(?:a|an|the|my|new)(?:\s+|$))+/, '')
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
    .flatMap((start) => {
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
      return [{ start: matched, asked, rank: asked ? (titled ? 2 : 1) : 0 }]
    })
    .sort((a, b) => b.rank - a.rank)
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
