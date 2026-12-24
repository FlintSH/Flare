// What the Connections list knows about a token without drawing anything:
// what kind it is, what it uploads with, and what an edit has to send.
import {
  API_SCOPE_CATALOG,
  MCP_SCOPE,
  holdsAdminScope,
} from '@/lib/integrations/bearer-routes'
import {
  type EffectiveUploadSettings,
  type UploadSettingsOptions,
  effectiveSettings,
  inheritSettings,
  sameSettings,
  settingsBase,
  uploadSettingsSummary,
} from '@/lib/uploads/choices'
import { UPLOAD_DEFAULTS } from '@/lib/uploads/defaults'
import {
  UPLOADER_CLIENT_IDS,
  type UploaderClientId,
} from '@/lib/uploads/uploader-clients/catalog'

import {
  DEFAULT_TOOL_SWITCHES,
  type ToolSwitches,
} from '../profile/tools/tool-switches'
import type { AgentConnection } from './connected-agents'
import {
  DEFAULT_TOKEN_LIFETIME,
  TOKEN_LIFETIMES,
  lifetimeAllowed,
  tokenExpiry,
} from './shared'
import type { Token } from './types'

/** The scope a connection needs before it can hold upload settings. */
export const UPLOAD_SCOPE = 'files:upload'

/** The screenshot tool a token was made for, if it is one this version knows. */
export function tokenTool(token: Pick<Token, 'tool'>): UploaderClientId | null {
  return (UPLOADER_CLIENT_IDS as string[]).includes(token.tool ?? '')
    ? (token.tool as UploaderClientId)
    : null
}

export type TokenState = 'live' | 'expired'

export function tokenState(
  token: Pick<Token, 'expiresAt'>,
  now = Date.now()
): TokenState {
  return token.expiresAt && new Date(token.expiresAt).getTime() <= now
    ? 'expired'
    : 'live'
}

export type Connection =
  | { type: 'token'; id: string; token: Token; state: TokenState }
  | { type: 'agent'; id: string; agent: AgentConnection }

/** Everything that uploads or acts for the account as one list, newest first. */
export function listConnections(
  tokens: readonly Token[],
  agents: readonly AgentConnection[],
  now = Date.now()
): Connection[] {
  const rows = [
    ...tokens.map((token) => ({
      at: token.createdAt,
      row: {
        type: 'token' as const,
        id: token.id,
        token,
        state: tokenState(token, now),
      },
    })),
    ...agents.map((agent) => ({
      at: agent.createdAt,
      row: { type: 'agent' as const, id: agent.id, agent },
    })),
  ]
  return rows
    .sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime())
    .map(({ row }) => row)
}

/**
 * What a connection may do, short enough for a row: up to two permissions by
 * name, then how many more. Agent access comes first, since it says what the
 * token is for. `available` leaves out what the role can no longer use.
 */
export function permissionSummary(
  scopes: readonly string[],
  available: (scope: string) => boolean = () => true
): string | null {
  const held = new Set(scopes)
  const labels = API_SCOPE_CATALOG.filter(
    ({ scope }) => held.has(scope) && available(scope)
  )
    .sort(
      (a, b) => Number(b.scope === MCP_SCOPE) - Number(a.scope === MCP_SCOPE)
    )
    .map(({ label }) => label)
  if (!labels.length) return null
  const [first, second, ...rest] = labels
  const shown = second ? `${first}, ${second}` : first
  return rest.length ? `${shown} +${rest.length}` : shown
}

/** The upload settings a connection carries: a profile, and its own over it. */
export type ConnectionSettings = {
  profileId: string | null
  options: UploadSettingsOptions
}

type ProfileSettings = Parameters<typeof settingsBase>[0]

export function connectionSettings(
  token: Pick<Token, 'profileId' | 'uploadOptions'>
): ConnectionSettings {
  return {
    profileId: token.profileId,
    options: inheritSettings(token.uploadOptions ?? {}),
  }
}

/**
 * What a command sends for a connection's upload settings. Both are cleared
 * for one that cannot upload: the server refuses to drop the upload scope
 * while either remains.
 */
export function settingsFields(
  settings: ConnectionSettings,
  uploads: boolean
): { profileId: string | null; uploadOptions: UploadSettingsOptions | null } {
  if (!uploads) return { profileId: null, uploadOptions: null }
  const options = inheritSettings(settings.options)
  return {
    profileId: settings.profileId,
    uploadOptions: Object.keys(options).length ? options : null,
  }
}

export type ConnectionDraft = {
  /** Null follows the kind's own name until the person types one. */
  name: string | null
  scopes: string[]
  settings: ConnectionSettings
  /** A lifetime in days, as `TOKEN_LIFETIMES` lists it. */
  lifetime: string
  switches: ToolSwitches
}

export function startingDraft(canUpload: boolean): ConnectionDraft {
  return {
    name: null,
    scopes: canUpload ? [UPLOAD_SCOPE] : [],
    settings: { profileId: null, options: {} },
    lifetime: DEFAULT_TOKEN_LIFETIME,
    switches: DEFAULT_TOOL_SWITCHES,
  }
}

/**
 * Whether closing the New connection form would lose anything: a name that
 * was typed, or a choice that is not the one the form opened with.
 * `untouchedName` is the name the form shows before anyone types.
 */
export function draftUnsaved(
  draft: ConnectionDraft,
  start: ConnectionDraft,
  untouchedName: string
): boolean {
  const { settings } = draft
  return (
    (draft.name !== null && draft.name.trim() !== untouchedName) ||
    !sameScopes(draft.scopes, start.scopes) ||
    settings.profileId !== null ||
    Object.keys(inheritSettings(settings.options)).length > 0 ||
    draft.lifetime !== start.lifetime ||
    JSON.stringify(draft.switches) !== JSON.stringify(start.switches)
  )
}

/** A lifetime in days as `TOKEN_LIFETIMES` lists it, or `keep` for no change. */
export const KEEP_EXPIRY = 'keep'

export type ConnectionForm = {
  name: string
  scopes: string[]
  settings: ConnectionSettings
  expiry: string
}

function sameScopes(a: readonly string[], b: readonly string[]) {
  return a.length === b.length && new Set([...a, ...b]).size === a.length
}

/**
 * What `update-token` needs for what the form changed, or null when nothing
 * did. Only changes are sent: an unchanged expiry may already be in the past,
 * unchanged permissions may no longer be grantable, and a stored `{}` still
 * fixes what the token uploads with, which sending no settings would lift.
 */
export function tokenChanges(
  token: Token,
  form: ConnectionForm,
  now = Date.now()
): Record<string, unknown> | null {
  const changes: Record<string, unknown> = {}
  const name = form.name.trim()
  if (name && name !== token.name) changes.name = name

  // A screenshot tool's connection only uploads; its permissions are fixed.
  const fixedScopes = token.tool !== null
  const scopes = fixedScopes ? token.scopes : form.scopes
  if (!fixedScopes && !sameScopes(scopes, token.scopes)) changes.scopes = scopes

  const uploads = scopes.includes(UPLOAD_SCOPE)
  const next = settingsFields(form.settings, uploads)
  const droppedUpload = !uploads && token.scopes.includes(UPLOAD_SCOPE)
  if (droppedUpload || next.profileId !== token.profileId)
    changes.profileId = next.profileId
  if (
    droppedUpload ||
    !sameSettings(form.settings.options, token.uploadOptions ?? {})
  )
    changes.uploadOptions = next.uploadOptions

  if (form.expiry !== KEEP_EXPIRY)
    changes.expiresAt = tokenExpiry(Number(form.expiry), now)

  return Object.keys(changes).length ? changes : null
}

export type ExpiryChoice = { value: string; label: string; disabled: boolean }

/**
 * When a token can expire: a lifetime from now, after what an existing one
 * already has. With an administration permission the server refuses a new
 * token past the limit, and an existing one later than it has.
 */
export function expiryChoices({
  token,
  scopes,
  formatDate,
  now = Date.now(),
}: {
  /** Left out for a new token. */
  token?: Pick<Token, 'expiresAt' | 'scopes'>
  scopes: readonly string[]
  formatDate: (date: Date) => string
  now?: number
}): ExpiryChoice[] {
  const lifetimes = TOKEN_LIFETIMES.map(([value, label]) => ({ value, label }))
  if (!token)
    return lifetimes.map((choice) => ({
      ...choice,
      disabled: !lifetimeAllowed(choice.value, holdsAdminScope(scopes)),
    }))

  const current = token.expiresAt ? new Date(token.expiresAt) : null
  const fixed = current !== null && holdsAdminScope(token.scopes)
  const later = (days: string) =>
    current !== null &&
    (days === '0' || now + Number(days) * 86_400_000 > current.getTime())
  return [
    {
      value: KEEP_EXPIRY,
      label: !current
        ? 'Never'
        : current.getTime() <= now
          ? `Expired ${formatDate(current)}`
          : `On ${formatDate(current)}`,
      disabled: false,
    },
    ...lifetimes
      // "Never" is already the first choice of a token that never expires.
      .filter(({ value }) => current !== null || value !== '0')
      .map((choice) => ({
        ...choice,
        disabled: fixed && later(choice.value),
      })),
  ]
}

/**
 * What a row says a connection uploads with, in one line. Null for one that
 * cannot upload, and while the profiles it might start from are loading.
 */
export function uploadsWith(
  token: Pick<Token, 'scopes' | 'profileId' | 'uploadOptions'>,
  {
    known,
    profiles,
    base,
    folders,
    tags,
    canShare,
  }: {
    known: readonly { id: string; name: string }[]
    /**
     * The profiles' settings: undefined while loading, null for a role that
     * cannot list them (it then starts from `base`).
     */
    profiles: ProfileSettings | null | undefined
    base?: EffectiveUploadSettings
    /** The account's folders, or null until they are known. */
    folders: readonly { id: string; name: string }[] | null
    tags?: readonly { id: string; name: string }[]
    canShare: boolean
  }
): string | null {
  if (!token.scopes.includes(UPLOAD_SCOPE)) return null
  if (profiles === undefined) return null
  // A role that cannot list its profiles cannot read what this one sets, so
  // the row names the profile instead of showing the Default in its place.
  const unread = profiles ? null : boundProfile(token, known)
  if (unread) return `${unread.name} profile`
  const under: EffectiveUploadSettings = profiles
    ? settingsBase(profiles, token.profileId)
    : (base ?? UPLOAD_DEFAULTS)
  const settings = effectiveSettings(under, token.uploadOptions ?? {})
  const folder = folders?.find(({ id }) => id === settings.folderId)
  // A saved folder that is gone is ignored: the upload is unfiled.
  const folderGone = !!settings.folderId && folders !== null && !folder
  return uploadSettingsSummary(
    folderGone ? { ...settings, folderId: null } : settings,
    {
      canShare,
      folderName: folder?.name,
      tagName: (id) => tags?.find((tag) => tag.id === id)?.name,
    }
  )
}

/** The profile a connection starts from, when it names one that exists. */
export function boundProfile<Profile extends { id: string }>(
  { profileId }: { profileId: string | null },
  known: readonly Profile[]
): Profile | null {
  return (profileId && known.find(({ id }) => id === profileId)) || null
}
