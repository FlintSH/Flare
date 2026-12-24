import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import {
  API_SCOPE_CATALOG,
  type ApiScope,
  MCP_SCOPE,
  isAdminScope,
  requiredApiScope,
  scopeUsable,
  scopeWorksOverApi,
} from '@/lib/integrations/bearer-routes'
import {
  MCP_SCOPES,
  TOOL_CATALOG,
  TOOL_NAMES,
  type ToolName,
  type ToolNeeds,
  type ToolRow,
  type ToolSubject,
  missingNeeds,
  moderationAllowed,
  needsMet,
  scopeAvailable,
  toolAllowed,
  toolListed,
} from '@/lib/mcp/catalog'
import {
  ALL_PERMISSIONS,
  type Permission,
  hasPermission,
} from '@/lib/permissions/catalog'

// The tool definitions import the services; this file only reads their names.
vi.mock('@/lib/database/prisma', () => ({ prisma: {} }))

/** Every role permission except the one that grants all the others. */
const ORDINARY_PERMISSIONS = ALL_PERMISSIONS.filter(
  (permission) => permission !== 'administrator'
)

/** A credential's scopes with the role permissions of the account behind it. */
const subject = (
  scopes: readonly string[],
  permissions: readonly string[]
): ToolSubject => ({
  scopes,
  can: (permission) => hasPermission({ permissions }, permission),
})
const without = <T>(values: readonly T[], value: T) =>
  values.filter((candidate) => candidate !== value)
const sorted = (values: readonly string[]) => [...values].sort()

const rows: [ToolName, ToolRow][] = TOOL_NAMES.map((name) => [
  name,
  TOOL_CATALOG[name],
])

describe('the tool list and the catalog', () => {
  let TOOLS: typeof import('@/lib/mcp/tools').TOOLS
  // Every tool module, loaded cold: slow on a busy machine, so it has its
  // own time and the tests below only read what it loaded.
  beforeAll(async () => {
    ;({ TOOLS } = await import('@/lib/mcp/tools'))
  }, 60_000)

  it('name exactly the same tools, each once', () => {
    const defined = TOOLS.map((tool) => tool.name)
    expect(new Set(defined).size, 'a tool is defined twice').toBe(
      defined.length
    )
    expect(sorted(defined)).toEqual(sorted(TOOL_NAMES))
  })

  it('lets exactly the tools whose rows have moderation needs take an account', () => {
    expect(
      sorted(TOOLS.filter((tool) => tool.moderation).map((tool) => tool.name))
    ).toEqual(
      sorted(
        TOOL_NAMES.filter((name) => (TOOL_CATALOG[name] as ToolRow).moderation)
      )
    )
  })

  it.each(rows)('%s has a short title for people', (_name, row) => {
    expect(row.title.trim()).toBe(row.title)
    expect(row.title.length).toBeGreaterThan(3)
    expect(row.title.length).toBeLessThanOrEqual(40)
  })
})

describe('the access rule', () => {
  it('needs every scope and every permission a tool lists', () => {
    const needs: ToolNeeds = {
      scopes: ['files:content', 'files:upload'],
      permissions: ['files.read', 'files.upload'],
    }
    expect(needsMet(needs, subject(needs.scopes, needs.permissions))).toBe(true)
    // A scope does not stand in for a permission, or the other way round.
    expect(
      missingNeeds(
        needs,
        subject(
          ['files:content', 'files.upload'],
          ['files.read', 'files:upload']
        )
      )
    ).toEqual({ scopes: ['files:upload'], permissions: ['files.upload'] })
    expect(needsMet(needs, subject(['files:content'], needs.permissions))).toBe(
      false
    )
    expect(needsMet(needs, subject(needs.scopes, ['files.read']))).toBe(false)
  })

  it('needs one of the permissions a tool offers as alternatives', () => {
    const can = (...permissions: Permission[]) =>
      toolAllowed('revoke_invite', subject(['invites:write'], permissions))
    expect(can('invites.create')).toBe(true)
    expect(can('invites.manage')).toBe(true)
    expect(can('users.create', 'users.roles')).toBe(false)
    expect(
      missingNeeds(TOOL_CATALOG.revoke_invite, subject(['invites:write'], []))
    ).toEqual({
      scopes: [],
      permissions: [],
      anyPermission: ['invites.create', 'invites.manage'],
    })
  })

  it('gives an administrator every permission and no scope', () => {
    const admin = (...scopes: string[]) =>
      toolAllowed('delete_user', subject(scopes, ['administrator']))
    expect(admin('admin:users')).toBe(true)
    expect(admin('admin:read')).toBe(false)
    expect(admin()).toBe(false)
  })

  it('lists a tool to its owner or to a moderator, and checks each on its own', () => {
    const owner = subject(['files:delete'], ['files.delete'])
    const moderator = subject(['admin:content'], ['content.delete'])
    expect(toolAllowed('delete_files', owner)).toBe(true)
    expect(moderationAllowed('delete_files', owner)).toBe(false)
    expect(toolAllowed('delete_files', moderator)).toBe(false)
    expect(moderationAllowed('delete_files', moderator)).toBe(true)
    for (const who of [owner, moderator])
      expect(toolListed('delete_files', who)).toBe(true)
    // Neither half of what a moderator needs is enough.
    expect(
      toolListed('delete_files', subject(['admin:content'], ['content.read']))
    ).toBe(false)
    expect(toolListed('delete_files', subject([], ['content.delete']))).toBe(
      false
    )
    // A tool without a moderator mode stays the owner's.
    expect(
      moderationAllowed(
        'move_files',
        subject(['admin:content'], ['administrator'])
      )
    ).toBe(false)
  })

  it('allows a tool whatever its effects need: they are checked per call', () => {
    const expiry = TOOL_CATALOG.set_file_expiry
    const organizer = subject(expiry.scopes, expiry.permissions)
    expect(toolAllowed('set_file_expiry', organizer)).toBe(true)
    expect(needsMet(expiry.effects.delete, organizer)).toBe(false)
    expect(needsMet(expiry.effects.make_private, organizer)).toBe(false)
  })
})

/**
 * What the handlers of session-only routes ask for as a plain string. The
 * catalog repeats these by hand, so a route that asks for something else
 * than its tool fails here.
 */
const SESSION_ROUTES: [method: string, file: string, needs: ToolNeeds[]][] = [
  [
    'GET',
    'users/[id]/files',
    [
      TOOL_CATALOG.search_files.moderation,
      TOOL_CATALOG.get_file.moderation,
      TOOL_CATALOG.read_file.moderation,
    ],
  ],
  [
    'PATCH',
    'users/[id]/files/[fileId]',
    [TOOL_CATALOG.set_file_sharing.moderation],
  ],
  [
    'DELETE',
    'users/[id]/files/[fileId]',
    [TOOL_CATALOG.delete_files.moderation],
  ],
  ['GET', 'users/[id]/urls', [TOOL_CATALOG.list_short_links.moderation]],
  [
    'DELETE',
    'users/[id]/urls/[urlId]',
    [TOOL_CATALOG.delete_short_link.moderation],
  ],
  ['DELETE', 'users/[id]', [TOOL_CATALOG.delete_user]],
  ['DELETE', 'users/[id]/avatar', [TOOL_CATALOG.update_user.effects.profile]],
  [
    'DELETE',
    'users/[id]/sessions',
    [TOOL_CATALOG.update_user.effects.sign_out],
  ],
  [
    'GET',
    'upload-profiles',
    [TOOL_CATALOG.get_account.effects.manage_upload_profiles],
  ],
  ['POST', 'upload-profiles', [TOOL_CATALOG.save_upload_profile]],
  ['PUT', 'upload-profiles/[id]', [TOOL_CATALOG.save_upload_profile]],
  ['PUT', 'upload-profiles/default', [TOOL_CATALOG.save_upload_profile]],
  ['DELETE', 'upload-profiles/[id]', [TOOL_CATALOG.delete_upload_profile]],
  ['POST', 'profile/avatar', [TOOL_CATALOG.update_profile]],
  ['PATCH', 'profile/embed', [TOOL_CATALOG.update_profile.effects.embed]],
  [
    'PATCH',
    'customization/preferences',
    [TOOL_CATALOG.update_profile.effects.theme_mode],
  ],
  ['GET', 'settings/email', [TOOL_CATALOG.get_instance_settings.effects.email]],
  ['PUT', 'settings/email', [TOOL_CATALOG.update_email_settings]],
]

/** The permission a handler passes to `requireSession`, from its source. */
function sessionPermission(method: string, path: string): string | undefined {
  const source = readFileSync(
    resolve(process.cwd(), 'app/api', path, 'route.ts'),
    'utf8'
  )
  const handler = source
    .split('\nexport const ')
    .find((part) => part.startsWith(`${method} = api(`))
  return /await requireSession\(\s*request,\s*'([^']+)'/.exec(
    handler ?? ''
  )?.[1]
}

describe('session-only routes', () => {
  it.each(SESSION_ROUTES)(
    '%s /api/%s asks what its MCP tools need',
    (method, path, needs) => {
      const permission = sessionPermission(method, path)
      expect(permission).toBeDefined()
      for (const { permissions } of needs)
        expect(permissions).toEqual([permission])
    }
  )
})

/** Permissions come from the route table by reference; scopes are written twice. */
describe('routes named tokens may call', () => {
  it.each<[method: string, path: string, tools: ToolName[]]>([
    ['GET', '/api/files', ['search_files', 'get_file']],
    [
      'POST',
      '/api/files',
      ['upload_file', 'create_paste', 'create_upload_url'],
    ],
    ['GET', '/api/urls', ['list_short_links']],
    ['POST', '/api/urls', ['create_short_link']],
    ['PATCH', '/api/urls/example', ['update_short_link']],
    ['DELETE', '/api/urls/example', ['delete_short_link']],
  ])('%s %s needs the scope its MCP tools need', (method, path, tools) => {
    for (const name of tools)
      expect(TOOL_CATALOG[name].scopes).toEqual([
        requiredApiScope(method, path),
      ])
  })
})

describe('annotations', () => {
  it('marks read tools harmless and administration writes destructive', () => {
    for (const [name, { annotations, scopes }] of rows)
      if (annotations.readOnly)
        expect(annotations.destructive, name).toBe(false)
      // Sending a test email changes nothing on the instance.
      else if (name !== 'send_test_email' && scopes.some(isAdminScope))
        expect(annotations.destructive, name).toBe(true)
  })
})

describe('where a scope works', () => {
  it('works over REST for the four scopes a named token can use, and for no other', () => {
    const scopes = API_SCOPE_CATALOG.map(({ scope }) => scope)
    const overApi = ['files:upload', 'files:read', 'urls:read', 'urls:write']
    expect(scopes.filter(scopeWorksOverApi)).toEqual(overApi)
    // The route table asks for the same four.
    expect(scopes.filter((scope) => scopeUsable(scope, () => true))).toEqual(
      overApi
    )
  })

  it('lists `mcp` for every scope a tool or effect needs, and uses every such scope', () => {
    const needed = new Set<string>()
    for (const name of TOOL_NAMES) {
      const row: ToolRow = TOOL_CATALOG[name]
      for (const needs of [
        row,
        ...Object.values(row.effects ?? {}),
        ...(row.moderation ? [row.moderation] : []),
      ])
        for (const scope of needs.scopes) needed.add(scope)
    }
    expect(MCP_SCOPES).toEqual(
      API_SCOPE_CATALOG.filter(({ surfaces }) =>
        (surfaces as readonly string[]).includes('mcp')
      ).map(({ scope }) => scope)
    )
    for (const scope of needed) expect(MCP_SCOPES).toContain(scope)
    // The marker opens the endpoint; no tool asks for it.
    expect(needed.has(MCP_SCOPE)).toBe(false)
    expect(sorted([...needed, MCP_SCOPE])).toEqual(sorted(MCP_SCOPES))
  })
})

describe('scopeAvailable', () => {
  const can = (granted: readonly Permission[]) => (permission: Permission) =>
    hasPermission({ permissions: granted }, permission)
  const restScopes = API_SCOPE_CATALOG.filter(({ surfaces }) =>
    (surfaces as readonly string[]).includes('api')
  ).map(({ scope }) => scope)
  /** No permission, each permission alone, and all of them. */
  const roles: Permission[][] = [
    [],
    ...ORDINARY_PERMISSIONS.map((permission) => [permission]),
    [...ORDINARY_PERMISSIONS],
    ['administrator'],
  ]

  it('offers a REST scope exactly when the REST rule does, with MCP on or off', () => {
    for (const mcp of [false, true])
      for (const scope of restScopes)
        for (const granted of roles)
          expect(
            scopeAvailable(scope, can(granted), mcp),
            `${scope} with ${granted.join(', ') || 'no permission'}`
          ).toBe(scopeUsable(scope, can(granted)))
  })

  it('never offers a scope only MCP honors while MCP is off', () => {
    for (const scope of without(MCP_SCOPES, MCP_SCOPE).filter(
      (candidate) => !restScopes.includes(candidate)
    ))
      for (const granted of roles)
        expect(scopeAvailable(scope, can(granted), false), scope).toBe(false)
  })

  it.each<[ApiScope, Permission[][], Permission[][]]>([
    [
      'files:content',
      [['files.read']],
      [[], ['files.upload'], without(ORDINARY_PERMISSIONS, 'files.read')],
    ],
    [
      'files:organize',
      // Expiry, folders and tags each stand alone.
      [['files.update'], ['folders.manage'], ['tags.manage']],
      [
        [],
        ['files.read'],
        ['files.share', 'files.delete', 'folders.share'],
        ORDINARY_PERMISSIONS.filter(
          (permission) =>
            !['files.update', 'folders.manage', 'tags.manage'].includes(
              permission
            )
        ),
      ],
    ],
    [
      'files:share',
      [['files.share'], ['folders.manage', 'folders.share']],
      [
        [],
        // A folder link needs both folder permissions.
        ['folders.share'],
        ['folders.manage'],
        // Expiry that makes a file private still needs the sharing permission.
        ['files.update'],
        ORDINARY_PERMISSIONS.filter(
          (permission) => !['files.share', 'folders.share'].includes(permission)
        ),
      ],
    ],
    [
      'files:delete',
      [['files.delete']],
      [
        [],
        ['files.update'],
        ['links.delete'],
        without(ORDINARY_PERMISSIONS, 'files.delete'),
      ],
    ],
    [
      'account:write',
      // The profile and the upload profiles each stand alone.
      [['profile.update'], ['uploadProfiles.manage']],
      [
        [],
        ['files.read'],
        // What an argument of update_profile needs is no use without the tool.
        ['appearance.personal', 'files.share', 'files.delete'],
        ORDINARY_PERMISSIONS.filter(
          (permission) =>
            !['profile.update', 'uploadProfiles.manage'].includes(permission)
        ),
      ],
    ],
  ])(
    'offers %s while MCP is on only to a role that could use it',
    (scope, enough, notEnough) => {
      for (const granted of enough)
        expect(
          scopeAvailable(scope, can(granted), true),
          `with ${granted.join(', ')}`
        ).toBe(true)
      for (const granted of notEnough)
        expect(
          scopeAvailable(scope, can(granted), true),
          `with ${granted.join(', ') || 'no permission'}`
        ).toBe(false)
      expect(scopeAvailable(scope, can(['administrator']), true)).toBe(true)
    }
  )

  it('offers the marker exactly while MCP is on, whatever the role allows', () => {
    for (const granted of roles) {
      expect(scopeAvailable(MCP_SCOPE, can(granted), true)).toBe(true)
      expect(scopeAvailable(MCP_SCOPE, can(granted), false)).toBe(false)
    }
  })

  const ADMIN = ['admin:read', 'admin:users', 'admin:content', 'admin:settings']

  it('never offers an administration scope while administration through MCP is off', () => {
    for (const scope of ADMIN)
      for (const granted of roles) {
        expect(scopeAvailable(scope, can(granted), true), scope).toBe(false)
        expect(scopeAvailable(scope, can(granted), true, false), scope).toBe(
          false
        )
        // Nor while the server itself is off.
        expect(scopeAvailable(scope, can(granted), false, true), scope).toBe(
          false
        )
      }
  })

  it.each<[string, Permission[][], Permission[][]]>([
    [
      'invites:write',
      [['invites.create'], ['invites.manage']],
      [[], ['users.create'], ['users.roles'], ['settings.security']],
    ],
    [
      'admin:read',
      [
        ['users.read'],
        ['roles.manage'],
        ['users.roles'],
        ['settings.read'],
        ['audit.read'],
      ],
      [
        [],
        ['files.read'],
        ['users.email'],
        ['settings.email'],
        ['content.read'],
      ],
    ],
    [
      'admin:users',
      [
        ['users.create'],
        ['users.update'],
        ['users.roles'],
        ['users.email'],
        ['users.sessions'],
        ['users.delete'],
        ['roles.manage'],
      ],
      [[], ['users.read'], ['invites.create'], ['content.delete']],
    ],
    [
      'admin:content',
      [['content.read'], ['content.update'], ['content.delete']],
      [[], ['files.read', 'files.delete'], ['users.read']],
    ],
    [
      'admin:settings',
      [
        ['settings.security'],
        ['settings.storage'],
        ['settings.general'],
        ['settings.email'],
        ['appearance.manage'],
      ],
      [[], ['settings.read'], ['appearance.personal'], ['invites.create']],
    ],
  ])(
    'offers %s while administration is on only to a role that could use it',
    (scope, enough, notEnough) => {
      for (const granted of enough)
        expect(
          scopeAvailable(scope, can(granted), true, true),
          `with ${granted.join(', ')}`
        ).toBe(true)
      for (const granted of notEnough)
        expect(
          scopeAvailable(scope, can(granted), true, true),
          `with ${granted.join(', ') || 'no permission'}`
        ).toBe(false)
      expect(scopeAvailable(scope, can(['administrator']), true, true)).toBe(
        true
      )
    }
  )

  it('offers invites without administration: they act on what the account may do itself', () => {
    expect(scopeAvailable('invites:write', can(['invites.create']), true)).toBe(
      true
    )
    expect(
      scopeAvailable('invites:write', can(['invites.create']), false)
    ).toBe(false)
  })

  it('never offers a scope that does not exist', () => {
    expect(scopeAvailable('files:everything', () => true, true)).toBe(false)
    expect(scopeAvailable('', () => true, true)).toBe(false)
  })
})
