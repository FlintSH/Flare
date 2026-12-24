import { describe, expect, it } from 'vitest'

import type { AgentConnection } from '@/components/integrations/connected-agents'
import {
  type ConnectionForm,
  KEEP_EXPIRY,
  boundProfile,
  connectionSettings,
  draftUnsaved,
  expiryChoices,
  listConnections,
  permissionSummary,
  profileGone,
  settingsFields,
  startingDraft,
  tokenChanges,
  tokenState,
  tokenTool,
  uploadsWith,
} from '@/components/integrations/connection-model'
import type { Token } from '@/components/integrations/types'

import { UPLOAD_DEFAULTS } from '@/lib/uploads/defaults'

const NOW = Date.parse('2026-12-09T12:00:00Z')
const DAY = 86_400_000
const at = (days: number) => new Date(NOW + days * DAY).toISOString()

const token = (changes: Partial<Token> = {}): Token => ({
  id: 'token',
  name: 'Blog script',
  scopes: ['files:upload'],
  profileId: null,
  uploadOptions: null,
  tool: null,
  expiresAt: null,
  revokedAt: null,
  lastUsedAt: null,
  createdAt: at(-10),
  ...changes,
})
const form = (
  of: Token,
  changes: Partial<ConnectionForm> = {}
): ConnectionForm => ({
  name: of.name,
  scopes: of.scopes,
  settings: connectionSettings(of),
  expiry: KEEP_EXPIRY,
  ...changes,
})
const changesTo = (of: Token, changes: Partial<ConnectionForm>) =>
  tokenChanges(of, form(of, changes), NOW)

describe('what a token is', () => {
  it('knows the screenshot tools, and nothing else', () => {
    expect(tokenTool(token({ tool: 'sharex' }))).toBe('sharex')
    expect(tokenTool(token({ tool: 'spectacle' }))).toBe('spectacle')
    expect(tokenTool(token())).toBeNull()
    expect(tokenTool(token({ tool: 'a-tool-from-later' }))).toBeNull()
  })

  it('is revoked before it is expired, and live until its expiry passes', () => {
    expect(tokenState(token(), NOW)).toBe('live')
    expect(tokenState(token({ expiresAt: at(1) }), NOW)).toBe('live')
    expect(tokenState(token({ expiresAt: at(0) }), NOW)).toBe('expired')
    expect(
      tokenState(token({ expiresAt: at(-1), revokedAt: at(-2) }), NOW)
    ).toBe('revoked')
  })
})

describe('the one list of connections', () => {
  const agent = (id: string, createdAt: string): AgentConnection => ({
    id,
    clientName: 'Claude Code',
    returnsTo: 'http://localhost:1/callback',
    scopes: ['files:read'],
    createdAt,
    lastUsedAt: null,
  })

  it('mixes tokens and agents newest first, with revoked tokens last', () => {
    const rows = listConnections(
      [
        token({ id: 'old', createdAt: at(-30) }),
        token({ id: 'revoked', createdAt: at(-1), revokedAt: at(0) }),
        token({ id: 'new', createdAt: at(-2) }),
        token({ id: 'expired', createdAt: at(-20), expiresAt: at(-5) }),
      ],
      [agent('agent', at(-3))],
      NOW
    )
    expect(rows.map(({ type, id }) => `${type}:${id}`)).toEqual([
      'token:new',
      'agent:agent',
      'token:expired',
      'token:old',
      'token:revoked',
    ])
    expect(
      rows.flatMap((row) => (row.type === 'token' ? [row.state] : []))
    ).toEqual(['live', 'expired', 'live', 'revoked'])
  })

  it('leaves the lists it was given in the order they came', () => {
    const tokens = [
      token({ id: 'old', createdAt: at(-30) }),
      token({ id: 'new', createdAt: at(-2) }),
    ]
    listConnections(tokens, [], NOW)
    expect(tokens.map(({ id }) => id)).toEqual(['old', 'new'])
  })
})

describe('permissionSummary', () => {
  it('names up to two permissions, then counts the rest', () => {
    expect(permissionSummary(['files:upload'])).toBe('Upload files')
    expect(permissionSummary(['files:read', 'files:upload'])).toBe(
      'Upload files, Read files'
    )
    expect(
      permissionSummary([
        'files:upload',
        'files:read',
        'urls:read',
        'urls:write',
      ])
    ).toBe('Upload files, Read files +2')
  })

  it('puts Agent access first, and leaves out what the role cannot use', () => {
    expect(permissionSummary(['files:read', 'mcp'])).toBe(
      'Agent access, Read files'
    )
    expect(
      permissionSummary(
        ['files:read', 'admin:read'],
        (scope) => scope !== 'admin:read'
      )
    ).toBe('Read files')
    expect(permissionSummary(['admin:read'], () => false)).toBeNull()
  })
})

describe('what a command sends for upload settings', () => {
  const settings = {
    profileId: 'blog',
    options: { visibility: 'PRIVATE' as const },
  }

  it('clears both when the connection cannot upload', () => {
    expect(settingsFields(settings, false)).toEqual({
      profileId: null,
      uploadOptions: null,
    })
  })

  it('sends settings with nothing chosen as none', () => {
    expect(settingsFields({ profileId: null, options: {} }, true)).toEqual({
      profileId: null,
      uploadOptions: null,
    })
    expect(
      settingsFields(
        { profileId: 'blog', options: { visibility: undefined } },
        true
      )
    ).toEqual({ profileId: 'blog', uploadOptions: null })
  })

  it('sends the profile as picked, whatever list the tokens came with', () => {
    // A profile made a moment ago is in the form's list before it is in the
    // one the tokens came with, so the pick is not checked against that.
    expect(settingsFields(settings, true)).toEqual({
      profileId: 'blog',
      uploadOptions: { visibility: 'PRIVATE' },
    })
  })

  it('starts a form on the Default when the token’s profile is gone', () => {
    const orphan = { profileId: 'deleted', uploadOptions: null }
    expect(connectionSettings(orphan, [{ id: 'blog' }])).toEqual({
      profileId: null,
      options: {},
    })
    expect(connectionSettings(orphan, [{ id: 'deleted' }]).profileId).toBe(
      'deleted'
    )
    // Without the list of profiles nothing is known to be gone.
    expect(connectionSettings(orphan).profileId).toBe('deleted')
    expect(profileGone({ profileId: 'blog' }, undefined)).toBe(false)
    expect(profileGone({ profileId: null }, [])).toBe(false)
  })
})

describe('the New connection form as it opens', () => {
  const start = startingDraft(true)

  it('ticks Upload files for a role that may upload, and nothing else', () => {
    expect(start).toMatchObject({
      name: null,
      scopes: ['files:upload'],
      settings: { profileId: null, options: {} },
      lifetime: '90',
    })
    expect(startingDraft(false).scopes).toEqual([])
  })

  it('holds nothing to lose until something is typed or chosen', () => {
    const unsaved = (changes: Partial<typeof start>) =>
      draftUnsaved({ ...start, ...changes }, start, 'API token')
    expect(unsaved({})).toBe(false)
    // The name the form shows before anyone types, typed back, is no change.
    expect(unsaved({ name: 'API token' })).toBe(false)
    expect(unsaved({ name: 'Blog script' })).toBe(true)
    expect(unsaved({ name: '' })).toBe(true)
    expect(unsaved({ scopes: [] })).toBe(true)
    expect(unsaved({ scopes: ['files:upload', 'files:read'] })).toBe(true)
    expect(unsaved({ lifetime: '30' })).toBe(true)
    expect(unsaved({ settings: { profileId: 'blog', options: {} } })).toBe(true)
    expect(
      unsaved({ settings: { profileId: null, options: { tagIds: ['a'] } } })
    ).toBe(true)
    // A chip opened and put back to inherit chose nothing.
    expect(
      unsaved({
        settings: { profileId: null, options: { visibility: undefined } },
      })
    ).toBe(false)
    expect(
      unsaved({
        switches: {
          ...start.switches,
          flameshot: { useWayland: true, useCompositor: false },
        },
      })
    ).toBe(true)
  })
})

describe('what an edit sends', () => {
  it('sends nothing when nothing changed', () => {
    expect(changesTo(token(), {})).toBeNull()
    expect(
      changesTo(
        token({
          profileId: 'blog',
          uploadOptions: { tagIds: ['a', 'b'] },
          expiresAt: at(-3),
        }),
        // The same tags in another order are the same settings.
        { settings: { profileId: 'blog', options: { tagIds: ['b', 'a'] } } }
      )
    ).toBeNull()
  })

  it('sends only what changed, trimmed', () => {
    expect(changesTo(token(), { name: '  Renamed ' })).toEqual({
      name: 'Renamed',
    })
    expect(changesTo(token(), { name: '   ' })).toBeNull()
    expect(
      changesTo(token(), { scopes: ['files:upload', 'files:read'] })
    ).toEqual({ scopes: ['files:upload', 'files:read'] })
    expect(
      changesTo(token(), {
        settings: { profileId: 'blog', options: {} },
      })
    ).toEqual({ profileId: 'blog' })
    expect(
      changesTo(token({ profileId: 'blog' }), {
        settings: { profileId: 'blog', options: { visibility: 'PRIVATE' } },
      })
    ).toEqual({ uploadOptions: { visibility: 'PRIVATE' } })
  })

  it('clears the profile and the settings with the upload permission', () => {
    const bound = token({
      scopes: ['files:upload', 'files:read'],
      profileId: 'blog',
      uploadOptions: { visibility: 'PRIVATE' },
    })
    expect(changesTo(bound, { scopes: ['files:read'] })).toEqual({
      scopes: ['files:read'],
      profileId: null,
      uploadOptions: null,
    })
    // Both are sent even when there was nothing to clear: the server
    // refuses to drop the permission while either remains.
    expect(
      changesTo(token({ scopes: ['files:upload', 'files:read'] }), {
        scopes: ['files:read'],
      })
    ).toEqual({ scopes: ['files:read'], profileId: null, uploadOptions: null })
  })

  it('never sends permissions for a screenshot tool', () => {
    const tool = token({ tool: 'sharex', name: 'ShareX' })
    expect(
      changesTo(tool, { name: 'Work laptop', scopes: ['files:read'] })
    ).toEqual({ name: 'Work laptop' })
    // Nor for a tool this version does not know.
    expect(
      changesTo(token({ tool: 'a-tool-from-later' }), {
        scopes: ['files:read'],
      })
    ).toBeNull()
  })

  it('leaves settings with nothing chosen alone until a setting changes', () => {
    // A stored `{}` still fixes what the token uploads with. Sending "none"
    // in its place would lift that, so opening the form changes nothing and
    // a rename sends the name alone.
    const fixed = token({ uploadOptions: {} })
    expect(changesTo(fixed, {})).toBeNull()
    expect(changesTo(fixed, { name: 'Renamed' })).toEqual({ name: 'Renamed' })
    expect(changesTo(fixed, { expiry: '30' })).toEqual({ expiresAt: at(30) })
    expect(
      changesTo(fixed, { scopes: ['files:upload', 'files:read'] })
    ).toEqual({ scopes: ['files:upload', 'files:read'] })
    // A profile is its own field: picking one does not send the settings.
    expect(
      changesTo(fixed, { settings: { profileId: 'blog', options: {} } })
    ).toEqual({ profileId: 'blog' })
    // Only a setting that was changed sends them.
    expect(
      changesTo(fixed, {
        settings: { profileId: null, options: { visibility: 'PRIVATE' } },
      })
    ).toEqual({ uploadOptions: { visibility: 'PRIVATE' } })
  })

  it('moves a token off a profile that is gone', () => {
    const orphan = token({ profileId: 'deleted' })
    // The form starts on the Default once the profile is known to be gone.
    expect(
      changesTo(orphan, { settings: connectionSettings(orphan, []) })
    ).toEqual({ profileId: null })
    // Not while the list of profiles is unknown.
    expect(changesTo(orphan, {})).toBeNull()
  })

  it('sends an expiry only when one is picked', () => {
    const expiring = token({ expiresAt: at(-3) })
    expect(changesTo(expiring, {})).toBeNull()
    expect(changesTo(expiring, { expiry: '30' })).toEqual({
      expiresAt: at(30),
    })
    expect(changesTo(expiring, { expiry: '0' })).toEqual({ expiresAt: null })
  })
})

describe('when a token can expire', () => {
  const formatDate = (date: Date) => date.toISOString().slice(0, 10)
  const choices = (
    of: Token | undefined,
    scopes: string[] = of?.scopes ?? []
  ) =>
    expiryChoices({ token: of, scopes, formatDate, now: NOW }).map(
      ({ value, label, disabled }) =>
        `${value}:${label}${disabled ? ' (off)' : ''}`
    )

  it('offers a new token every lifetime, within 90 days for administration', () => {
    expect(choices(undefined, ['files:read'])).toEqual([
      '30:In 30 days',
      '90:In 90 days',
      '365:In 1 year',
      '0:Never',
    ])
    expect(choices(undefined, ['mcp', 'admin:read'])).toEqual([
      '30:In 30 days',
      '90:In 90 days',
      '365:In 1 year (off)',
      '0:Never (off)',
    ])
  })

  it('starts an existing token on the expiry it has', () => {
    expect(choices(token())).toEqual([
      'keep:Never',
      '30:In 30 days',
      '90:In 90 days',
      '365:In 1 year',
    ])
    expect(choices(token({ expiresAt: at(40) }))).toEqual([
      'keep:On 2027-01-18',
      '30:In 30 days',
      '90:In 90 days',
      '365:In 1 year',
      '0:Never',
    ])
    expect(choices(token({ expiresAt: at(-1) }))[0]).toBe(
      'keep:Expired 2026-12-08'
    )
  })

  it('offers a token with an administration permission nothing later', () => {
    const admin = token({
      scopes: ['mcp', 'admin:read'],
      expiresAt: at(40),
    })
    expect(choices(admin)).toEqual([
      'keep:On 2027-01-18',
      '30:In 30 days',
      '90:In 90 days (off)',
      '365:In 1 year (off)',
      '0:Never (off)',
    ])
  })
})

describe('what a row says a connection uploads with', () => {
  const profiles = {
    accountOptions: {},
    defaultProfileId: 'default',
    profiles: [
      { id: 'default', options: { visibility: 'PRIVATE' as const } },
      { id: 'blog', options: { tagIds: ['a'], folderId: 'posts' } },
    ],
  }
  const known = [
    { id: 'default', name: 'Default' },
    { id: 'blog', name: 'Blog' },
  ]
  const folders = [{ id: 'posts', name: 'Posts' }]
  const tags = [
    { id: 'a', name: 'wip' },
    { id: 'b', name: 'blog' },
  ]
  const says = (
    of: Partial<Token>,
    context: Partial<Parameters<typeof uploadsWith>[1]> = {}
  ) =>
    uploadsWith(token(of), {
      known,
      profiles,
      folders,
      canShare: true,
      ...context,
    })

  it('says nothing for a connection that cannot upload', () => {
    expect(says({ scopes: ['files:read'] })).toBeNull()
  })

  it('starts from the default profile when the connection names none', () => {
    expect(says({})).toEqual({
      summary: 'Private · Never expires · Unfiled',
    })
  })

  it('names the tags once it has them, and counts them until then', () => {
    expect(says({ profileId: 'blog' }, { tags })).toEqual({
      summary: 'Public · Never expires · into Posts · wip',
    })
    expect(says({ uploadOptions: { tagIds: ['a', 'b'] } }, { tags })).toEqual({
      summary: 'Private · Never expires · Unfiled · blog, wip',
    })
    // A tag whose name is not known yet is counted with the rest.
    expect(
      says({ uploadOptions: { tagIds: ['a', 'gone'] } }, { tags })
    ).toEqual({ summary: 'Private · Never expires · Unfiled · 2 tags' })
  })

  it('names the profile for a role that cannot read what it sets', () => {
    // Without the profiles' settings the row would show the Default's.
    expect(says({ profileId: 'blog' }, { profiles: null })).toEqual({
      summary: 'Blog profile',
    })
    expect(boundProfile({ profileId: 'blog' }, known)).toEqual(known[1])
    expect(boundProfile({ profileId: 'deleted' }, known)).toBeNull()
    expect(boundProfile({ profileId: null }, known)).toBeNull()
  })

  it('puts the connection’s own settings over its profile', () => {
    expect(says({ profileId: 'blog' })).toEqual({
      summary: 'Public · Never expires · into Posts · 1 tag',
    })
    expect(
      says({
        profileId: 'blog',
        uploadOptions: { visibility: 'PRIVATE', folderId: null },
      })
    ).toEqual({ summary: 'Private · Never expires · Unfiled · 1 tag' })
  })

  it('leaves out a folder that is gone, once the folders are known', () => {
    expect(says({ profileId: 'blog' }, { folders: [] })).toEqual({
      summary: 'Public · Never expires · Unfiled · 1 tag',
    })
    expect(says({ profileId: 'blog' }, { folders: null })).toEqual({
      summary: 'Public · Never expires · into a folder · 1 tag',
    })
  })

  it('says the profile is gone, whatever else is known', () => {
    expect(says({ profileId: 'deleted' })).toEqual({ problem: 'profile-gone' })
    expect(says({ profileId: 'deleted' }, { profiles: undefined })).toEqual({
      problem: 'profile-gone',
    })
  })

  it('waits for the profiles, and starts from the base without them', () => {
    expect(says({}, { profiles: undefined })).toBeNull()
    expect(
      says(
        { uploadOptions: { tagIds: ['a', 'b'] } },
        {
          profiles: null,
          base: { ...UPLOAD_DEFAULTS, visibility: 'PRIVATE' },
        }
      )
    ).toEqual({ summary: 'Private · Never expires · Unfiled · 2 tags' })
    expect(says({}, { profiles: null })).toEqual({
      summary: 'Public · Never expires · Unfiled',
    })
  })
})
