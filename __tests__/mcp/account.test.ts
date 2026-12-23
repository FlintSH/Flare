import pkg from '@/package.json'
import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { DEFAULT_CONFIG } from '@/lib/config'
import type { AgentPrincipal } from '@/lib/mcp/auth'
import { TOOL_NAMES, toolAllowed, toolListed } from '@/lib/mcp/catalog'
import { mcpHandler } from '@/lib/mcp/server'
import { accountTools } from '@/lib/mcp/tools/account'
import { accountSettingsSchema, profileTools } from '@/lib/mcp/tools/profile'
import { DEFAULT_PERMISSIONS, hasPermission } from '@/lib/permissions/catalog'

const mocks = vi.hoisted(() => ({
  config: vi.fn(),
  user: vi.fn(),
  profiles: vi.fn(),
  tagNames: vi.fn(),
  folders: vi.fn(),
}))
vi.mock('@/lib/config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/config')>()),
  getConfig: mocks.config,
}))
vi.mock('@/lib/database/prisma', () => ({
  prisma: {
    user: { findUnique: mocks.user },
    uploadProfile: { findMany: mocks.profiles },
    vaultTag: { findMany: mocks.tagNames },
  },
}))
vi.mock('@/lib/folders/service', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/folders/service')>()),
  listFolders: mocks.folders,
}))

const MB = 1024 * 1024
const GB = 1024 * MB
const FILE_AND_LINK_SCOPES = [
  'files:upload',
  'files:read',
  'files:content',
  'files:organize',
  'files:share',
  'files:delete',
  'urls:read',
  'urls:write',
]
const EVERY_SCOPE = [
  ...FILE_AND_LINK_SCOPES,
  'account:write',
  'integrations:write',
]

function principal(
  scopes: string[],
  permissions: readonly string[] = DEFAULT_PERMISSIONS,
  override: Partial<AgentPrincipal> = {}
): AgentPrincipal {
  return {
    user: {
      id: 'user-1',
      storageUsed: 7,
      urlId: 'alex',
      vanityId: null,
      permissions: [...permissions],
      roles: [
        {
          id: 'role-member',
          name: 'Member',
          description: '',
          color: '#000000',
          position: 10,
          systemKey: null,
          permissions: [...permissions],
        },
        {
          id: 'role-everyone',
          name: 'Everyone',
          description: '',
          color: '#000000',
          position: 0,
          systemKey: 'everyone',
          permissions: [],
        },
      ],
      randomizeFileUrls: true,
      credential: 'token',
      apiToken: { id: 't1', scopes: [...scopes, 'mcp'], profileId: null },
    },
    name: 'Alex',
    scopes,
    credentialKey: `token:${randomUUID()}`,
    can: (permission) => hasPermission({ permissions }, permission),
    ...override,
  }
}

/** One request through the real server, as a 2026-07-28 client sends it. */
async function rpc(
  who: AgentPrincipal,
  method: string,
  params: Record<string, unknown> = {}
) {
  const response = await mcpHandler().fetch(
    new Request('http://127.0.0.1:3000/api/mcp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'mcp-protocol-version': '2026-07-28',
        'mcp-method': method,
        ...(method === 'tools/call' ? { 'mcp-name': String(params.name) } : {}),
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method,
        params: {
          ...params,
          _meta: {
            'io.modelcontextprotocol/protocolVersion': '2026-07-28',
            'io.modelcontextprotocol/clientInfo': {
              name: 'test',
              version: '1',
            },
            'io.modelcontextprotocol/clientCapabilities': {},
          },
        },
      }),
    }),
    {
      authInfo: {
        token: '',
        clientId: who.credentialKey,
        scopes: [...who.scopes],
        extra: { principal: who },
      },
    }
  )
  return (await response.json()).result
}

type Account = {
  account: { id: string; name?: string; roles: string[] }
  instance: { url: string; version: string }
  connection: {
    scopes: string[]
    tools: string[]
    not_granted?: { permission: string; scope: string; tools: string[] }[]
    how_to_allow?: string
    moderator_only?: string[]
    upload_profile?: { id: string; name?: string }
    upload_settings_fixed?: boolean
  }
  storage?: { used_bytes: number; quota_bytes?: number }
  uploads?: { max_file_bytes: number; remaining_bytes?: number }
  upload_profiles?: {
    id: string
    name: string
    default?: boolean
    revision?: string
    [setting: string]: unknown
  }[]
  settings?: Record<string, unknown>
}

/** The account's row. Each reader selects what it needs from it. */
const accountRow = {
  storageUsed: 1024,
  defaultUploadProfileId: 'profile-screens',
  name: 'Alex',
  email: 'alex@signin.example',
  password: '$2b$10$stored-password-hash',
  vanityId: 'alex-files',
  randomizeFileUrls: true,
  defaultFileExpiration: 'WEEK',
  defaultFileExpirationAction: 'SET_PRIVATE',
  image: '/api/avatars/user-1-abc.jpg',
  preferences: {
    customization: { themeMode: 'dark' },
    embed: { mode: 'rich', design: 'custom', title: '{{filename}}' },
  },
}
/** The same account, as `update_profile` answers its settings. */
const settings = {
  name: 'Alex',
  vanity_id: 'alex-files',
  randomize_file_urls: true,
  default_expiry: 'week',
  default_expiry_action: 'make_private',
  theme_mode: 'dark',
  embed: { mode: 'rich', design: 'custom', title: '{{filename}}' },
  personal_embeds: true,
  avatar_url: 'https://files.example.com/api/avatars/user-1-abc.jpg',
}

/** `get_account` as the server answers it, checked against its output schema. */
async function getAccount(who: AgentPrincipal): Promise<Account> {
  const result = await rpc(who, 'tools/call', {
    name: 'get_account',
    arguments: {},
  })
  expect(result.isError, JSON.stringify(result.content)).toBeFalsy()
  const structured = result.structuredContent
  // The same answer as text, and nothing the output schema does not describe.
  expect(JSON.parse(result.content[0].text)).toEqual(structured)
  expect(accountTools[0].output.parse(structured)).toEqual(structured)
  return structured
}

let quotaGb: number | null
let uploadMb: number
beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv('NEXTAUTH_URL', 'https://files.example.com/')
  quotaGb = null
  uploadMb = 250
  mocks.config.mockImplementation(async () => {
    const config = structuredClone(DEFAULT_CONFIG)
    config.settings.general.storage.maxUploadSize = {
      value: uploadMb,
      unit: 'MB',
    }
    config.settings.general.storage.quotas = {
      enabled: quotaGb !== null,
      default: { value: quotaGb ?? 10, unit: 'GB' },
    }
    return config
  })
  mocks.user.mockResolvedValue(accountRow)
  // Like the database, the list holds only the rows the filter names.
  mocks.profiles.mockImplementation(
    async ({ where }: { where: { id?: string } }) =>
      [
        {
          id: 'profile-private',
          name: 'Private',
          options: { visibility: 'PRIVATE' },
          updatedAt: new Date('2026-11-20T10:00:00.000Z'),
        },
        {
          id: 'profile-screens',
          name: 'Screenshots',
          options: {
            visibility: 'PUBLIC',
            expiration: 'WEEK',
            expiryAction: 'SET_PRIVATE',
            randomizeFileUrls: true,
            shareStyle: 'minimal',
            tagIds: ['tag-work', 'tag-gone'],
          },
          updatedAt: new Date('2026-11-21T11:30:00.000Z'),
        },
      ].filter((profile) => !where.id || profile.id === where.id)
  )
  mocks.tagNames.mockResolvedValue([{ id: 'tag-work', name: 'Work' }])
  mocks.folders.mockResolvedValue([
    { id: 'folder-work', name: 'Work', parentId: null },
    { id: 'folder-shots', name: 'Shots', parentId: 'folder-work' },
  ])
})
afterEach(() => vi.unstubAllEnvs())

describe('get_account', () => {
  it('needs no scope: any connection can ask who it acts as', async () => {
    const answer = await getAccount(principal([]))
    expect(answer).toEqual({
      account: { id: 'user-1', name: 'Alex', roles: ['Member', 'Everyone'] },
      instance: { url: 'https://files.example.com', version: pkg.version },
      connection: {
        scopes: [],
        tools: ['get_account'],
        not_granted: expect.any(Array),
        how_to_allow: expect.any(String),
      },
    })
    expect(mocks.profiles).not.toHaveBeenCalled()
  })

  it('reads the account as the connection it serves', async () => {
    await getAccount(principal(['files:read']))
    expect(mocks.user).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'user-1' } })
    )
  })

  it('leaves out the name of an account that has none', async () => {
    const answer = await getAccount(principal([], [], { name: null }))
    expect(answer.account).toEqual({
      id: 'user-1',
      roles: ['Member', 'Everyone'],
    })
  })

  it('states the scopes the connection acts with, without the marker', async () => {
    const answer = await getAccount(principal(['urls:read', 'files:read']))
    expect(answer.connection.scopes).toEqual(['urls:read', 'files:read'])
    expect(answer.connection.scopes).not.toContain('mcp')
  })

  describe('storage', () => {
    it.each([['files:read'], ['files:upload'], ['files:read', 'files:upload']])(
      'is shown to a connection with %s whose role allows the same',
      async (...scopes) => {
        const answer = await getAccount(principal(scopes))
        expect(answer.storage).toEqual({ used_bytes: 1024 * MB })
      }
    )

    it.each([
      [[]],
      [['files:content']],
      [['files:organize', 'files:share', 'files:delete']],
      [['urls:read', 'urls:write']],
      [
        EVERY_SCOPE.filter(
          (scope) => !['files:read', 'files:upload'].includes(scope)
        ),
      ],
    ])(
      'is not shown to a connection with %j, whatever the role allows',
      async (scopes) => {
        for (const permissions of [DEFAULT_PERMISSIONS, ['administrator']]) {
          const answer = await getAccount(principal(scopes, permissions))
          expect(answer).not.toHaveProperty('storage')
          expect(JSON.stringify(answer)).not.toContain('used_bytes')
        }
      }
    )

    // A scope shows storage only while the role still allows what it is for.
    it.each<[string, string[], string[], boolean]>([
      [
        'is shown for files:read with files.read',
        ['files:read'],
        ['files.read'],
        true,
      ],
      [
        'is shown for files:upload with files.upload',
        ['files:upload'],
        ['files.upload'],
        true,
      ],
      [
        'is not shown for files:read without files.read',
        ['files:read'],
        ['files.upload'],
        false,
      ],
      [
        'is not shown for files:upload without files.upload',
        ['files:upload'],
        ['files.read'],
        false,
      ],
      [
        'is shown for both scopes with one of the permissions',
        ['files:read', 'files:upload'],
        ['files.upload'],
        true,
      ],
      [
        'is not shown for both scopes with neither permission',
        ['files:read', 'files:upload'],
        ['links.read', 'folders.manage'],
        false,
      ],
      [
        'is not shown for every scope and a role that allows nothing',
        EVERY_SCOPE,
        [],
        false,
      ],
      [
        'is shown for files:read and an administrator',
        ['files:read'],
        ['administrator'],
        true,
      ],
    ])('%s', async (_what, scopes, permissions, shown) => {
      const answer = await getAccount(principal(scopes, permissions))
      if (shown) expect(answer.storage).toEqual({ used_bytes: 1024 * MB })
      else {
        expect(answer).not.toHaveProperty('storage')
        expect(JSON.stringify(answer)).not.toContain('used_bytes')
      }
    })

    it('states the quota when the instance has one', async () => {
      quotaGb = 10
      const answer = await getAccount(principal(['files:read']))
      expect(answer.storage).toEqual({
        used_bytes: 1 * GB,
        quota_bytes: 10 * GB,
      })
    })

    it('states no quota for an account that bypasses it', async () => {
      quotaGb = 10
      const answer = await getAccount(
        principal(['files:read'], [...DEFAULT_PERMISSIONS, 'quotas.bypass'])
      )
      expect(answer.storage).toEqual({ used_bytes: 1 * GB })
    })

    it('reports what the account stores now, not what the credential last saw', async () => {
      mocks.user.mockResolvedValue({
        storageUsed: 2.5,
        defaultUploadProfileId: null,
      })
      expect((await getAccount(principal(['files:read']))).storage).toEqual({
        used_bytes: 2.5 * MB,
      })
      // An account row that cannot be read falls back to the credential's.
      mocks.user.mockResolvedValue(null)
      expect((await getAccount(principal(['files:read']))).storage).toEqual({
        used_bytes: 7 * MB,
      })
    })
  })

  describe('upload limits', () => {
    it('are shown to a connection with files:upload whose role may upload', async () => {
      const answer = await getAccount(principal(['files:upload']))
      expect(answer.uploads).toEqual({ max_file_bytes: 250 * MB })
      // The permission to upload is all the role needs for them.
      expect(
        (await getAccount(principal(['files:upload'], ['files.upload'])))
          .uploads
      ).toEqual({ max_file_bytes: 250 * MB })
    })

    it('are not shown to an account whose role may not upload, whatever the scopes', async () => {
      const cannotUpload = DEFAULT_PERMISSIONS.filter(
        (permission) => permission !== 'files.upload'
      )
      for (const scopes of [['files:upload'], EVERY_SCOPE]) {
        const answer = await getAccount(principal(scopes, cannotUpload))
        expect(answer).not.toHaveProperty('uploads')
        expect(answer.connection.tools).not.toContain('upload_file')
      }
      // Storage then rests on the scope and permission to view files alone.
      expect(
        await getAccount(principal(['files:upload'], cannotUpload))
      ).not.toHaveProperty('storage')
      expect(
        (await getAccount(principal(EVERY_SCOPE, cannotUpload))).storage
      ).toEqual({ used_bytes: 1024 * MB })
    })

    it.each([
      [[]],
      [['files:read']],
      [['files:read', 'files:content', 'urls:read']],
      [EVERY_SCOPE.filter((scope) => scope !== 'files:upload')],
    ])('are not shown to a connection with %j', async (scopes) => {
      const answer = await getAccount(principal(scopes))
      expect(answer).not.toHaveProperty('uploads')
      expect(JSON.stringify(answer)).not.toContain('max_file_bytes')
    })

    it('state what the quota has left', async () => {
      quotaGb = 10
      const answer = await getAccount(principal(['files:upload']))
      expect(answer.uploads).toEqual({
        max_file_bytes: 250 * MB,
        remaining_bytes: 9 * GB,
      })
    })

    it('are whole bytes that still fit, whatever fraction the settings hold', async () => {
      uploadMb = 1.3
      quotaGb = 1.2
      const answer = await getAccount(principal(['files:upload']))
      // 1.3 MB is 1,363,148.8 bytes, and 1.2 GB is 1,288,490,188.8.
      expect(answer.uploads).toEqual({
        max_file_bytes: 1_363_148,
        remaining_bytes: 214_748_364,
      })
      expect(answer.storage).toEqual({
        used_bytes: 1 * GB,
        quota_bytes: 1_288_490_188,
      })
    })

    it('state zero, not a negative number, for an account over its quota', async () => {
      quotaGb = 1
      mocks.user.mockResolvedValue({
        storageUsed: 2048,
        defaultUploadProfileId: null,
      })
      const answer = await getAccount(principal(['files:upload']))
      expect(answer.uploads?.remaining_bytes).toBe(0)
    })

    it('state no remaining amount without a quota', async () => {
      const answer = await getAccount(principal(['files:upload']))
      expect(answer.uploads).not.toHaveProperty('remaining_bytes')
    })
  })

  describe('upload profiles', () => {
    it('are listed for a connection with files:upload whose role manages profiles', async () => {
      const answer = await getAccount(principal(['files:upload']))
      expect(answer.upload_profiles).toEqual([
        { id: 'profile-private', name: 'Private' },
        { id: 'profile-screens', name: 'Screenshots', default: true },
      ])
      expect(mocks.profiles).toHaveBeenCalledWith({
        where: { userId: 'user-1' },
        orderBy: { name: 'asc' },
        // Names to pass as `profile`, never the settings they hold.
        select: { id: true, name: true },
      })
    })

    it('are an empty list for an account that has none', async () => {
      mocks.profiles.mockResolvedValue([])
      expect(
        (await getAccount(principal(['files:upload']))).upload_profiles
      ).toEqual([])
    })

    it('are not listed when the role does not manage profiles, as the profile list route refuses', async () => {
      const answer = await getAccount(
        principal(
          EVERY_SCOPE,
          DEFAULT_PERMISSIONS.filter(
            (permission) => permission !== 'uploadProfiles.manage'
          )
        )
      )
      expect(answer).not.toHaveProperty('upload_profiles')
      // The limits need only the scope and the permission to upload.
      expect(answer.uploads).toEqual({ max_file_bytes: 250 * MB })
      expect(mocks.profiles).not.toHaveBeenCalled()
    })

    it('are not listed for an account that manages profiles but may not upload, without the scope to change them', async () => {
      const answer = await getAccount(
        principal(
          FILE_AND_LINK_SCOPES,
          DEFAULT_PERMISSIONS.filter(
            (permission) => permission !== 'files.upload'
          )
        )
      )
      expect(answer).not.toHaveProperty('upload_profiles')
      expect(answer).not.toHaveProperty('uploads')
      expect(mocks.profiles).not.toHaveBeenCalled()
    })

    it('are listed with exactly the scope and the two permissions they need', async () => {
      const answer = await getAccount(
        principal(['files:upload'], ['files.upload', 'uploadProfiles.manage'])
      )
      expect(answer.upload_profiles).toHaveLength(2)
      expect(answer.uploads).toEqual({ max_file_bytes: 250 * MB })
    })

    it.each([
      [[]],
      [['files:read']],
      [FILE_AND_LINK_SCOPES.filter((scope) => scope !== 'files:upload')],
    ])(
      'are not listed for a connection with %j, whatever the role allows',
      async (scopes) => {
        const answer = await getAccount(principal(scopes, ['administrator']))
        expect(answer).not.toHaveProperty('upload_profiles')
        expect(mocks.profiles).not.toHaveBeenCalled()
      }
    )

    it('mark no default when the account has none', async () => {
      mocks.user.mockResolvedValue({
        storageUsed: 0,
        defaultUploadProfileId: null,
      })
      const answer = await getAccount(principal(['files:upload']))
      expect(answer.upload_profiles).toEqual([
        { id: 'profile-private', name: 'Private' },
        { id: 'profile-screens', name: 'Screenshots' },
      ])
    })
  })

  describe('upload profiles for a connection that may change them', () => {
    /** Every profile as save_upload_profile answers it. */
    const managed = [
      {
        id: 'profile-private',
        name: 'Private',
        revision: '2026-11-20T10:00:00.000Z',
        visibility: 'private',
      },
      {
        id: 'profile-screens',
        name: 'Screenshots',
        default: true,
        revision: '2026-11-21T11:30:00.000Z',
        visibility: 'public',
        expiry: 'week',
        expiry_action: 'make_private',
        randomize_file_urls: true,
        share_style: 'minimal',
        // By name; a tag that no longer exists is left out.
        tags: ['Work'],
      },
    ]
    const names = [
      { id: 'profile-private', name: 'Private' },
      { id: 'profile-screens', name: 'Screenshots', default: true },
    ]
    const boundTo = (profileId: string, scopes: string[]) => {
      const who = principal(scopes)
      who.user.apiToken = { ...who.user.apiToken!, profileId }
      return who
    }

    it('are listed with their settings and revision for account:write alone, uploading or not', async () => {
      const answer = await getAccount(principal(['account:write']))
      expect(answer.upload_profiles).toEqual(managed)
      expect(mocks.profiles).toHaveBeenCalledExactlyOnceWith({
        where: { userId: 'user-1' },
        orderBy: { name: 'asc' },
        select: { id: true, name: true, options: true, updatedAt: true },
      })
      expect(mocks.tagNames).toHaveBeenCalledExactlyOnceWith({
        where: { userId: 'user-1', id: { in: ['tag-work', 'tag-gone'] } },
        select: { id: true, name: true },
      })
      // Changing profiles is not uploading: no limits, no storage.
      expect(answer).not.toHaveProperty('uploads')
      expect(answer).not.toHaveProperty('storage')
      // The role needs only the permission to manage profiles for it.
      expect(
        (
          await getAccount(
            principal(['account:write'], ['uploadProfiles.manage'])
          )
        ).upload_profiles
      ).toEqual(managed)
    })

    it('are listed by name alone for files:upload alone', async () => {
      const answer = await getAccount(principal(['files:upload']))
      expect(answer.upload_profiles).toEqual(names)
      expect(mocks.tagNames).not.toHaveBeenCalled()
      expect(JSON.stringify(answer)).not.toContain('revision')
    })

    it('are listed with their settings for both scopes', async () => {
      const answer = await getAccount(
        principal(['files:upload', 'account:write'])
      )
      expect(answer.upload_profiles).toEqual(managed)
      expect(answer.uploads).toEqual({ max_file_bytes: 250 * MB })
      expect(mocks.profiles).toHaveBeenCalledOnce()
    })

    it('name the folder a profile puts files in by its path, and no folder that is gone', async () => {
      const rows = [
        { id: 'p-shots', name: 'Shots', folderId: 'folder-shots' },
        { id: 'p-stale', name: 'Stale', folderId: 'folder-deleted' },
        { id: 'p-plain', name: 'Plain' },
      ]
      mocks.profiles.mockResolvedValue(
        rows.map(({ id, name, folderId }) => ({
          id,
          name,
          options: folderId ? { folderId } : {},
          updatedAt: new Date('2026-11-20T10:00:00.000Z'),
        }))
      )
      const answer = await getAccount(principal(['account:write']))
      const revision = '2026-11-20T10:00:00.000Z'
      expect(answer.upload_profiles).toEqual([
        { id: 'p-shots', name: 'Shots', revision, folder: 'Work/Shots' },
        // Uploads ignore a folder that was deleted, so it is not named.
        { id: 'p-stale', name: 'Stale', revision },
        { id: 'p-plain', name: 'Plain', revision },
      ])
      // The account's folders are read once, however many profiles name one.
      expect(mocks.folders).toHaveBeenCalledExactlyOnceWith('user-1')
    })

    it('read no folders when no profile names one, or when only names are listed', async () => {
      await getAccount(principal(['account:write']))
      await getAccount(principal(['files:upload']))
      expect(mocks.folders).not.toHaveBeenCalled()
    })

    it('are only the bound one, by name, for a bound token, whatever it may change', async () => {
      // A bound token may change no profile, so it is shown what it
      // uploads with and nothing it could not use.
      for (const scopes of [
        ['files:upload', 'account:write'],
        ['account:write'],
        EVERY_SCOPE,
      ]) {
        mocks.profiles.mockClear()
        const answer = await getAccount(boundTo('profile-private', scopes))
        expect(answer.connection.upload_profile).toEqual({
          id: 'profile-private',
          name: 'Private',
        })
        expect(answer.upload_profiles, scopes.join(' ')).toEqual([names[0]])
        expect(mocks.profiles).toHaveBeenCalledExactlyOnceWith({
          where: { userId: 'user-1', id: 'profile-private' },
          orderBy: { name: 'asc' },
          select: { id: true, name: true },
        })
        expect(JSON.stringify(answer.upload_profiles)).not.toContain('revision')
        expect(JSON.stringify(answer)).not.toContain('Screenshots')
      }
      expect(mocks.tagNames).not.toHaveBeenCalled()
    })

    it('are only the bound one, by name, for a bound token that may not change them', async () => {
      const answer = await getAccount(
        boundTo('profile-private', ['files:upload'])
      )
      expect(answer.upload_profiles).toEqual([names[0]])
      expect(mocks.profiles).toHaveBeenCalledExactlyOnceWith({
        where: { userId: 'user-1', id: 'profile-private' },
        orderBy: { name: 'asc' },
        select: { id: true, name: true },
      })
      expect(JSON.stringify(answer)).not.toContain('Screenshots')
    })

    it('are not listed when the role does not manage profiles, whatever the scopes', async () => {
      const cannotManage = DEFAULT_PERMISSIONS.filter(
        (permission) => permission !== 'uploadProfiles.manage'
      )
      for (const scopes of [
        ['account:write'],
        ['files:upload', 'account:write'],
        EVERY_SCOPE,
      ]) {
        const answer = await getAccount(principal(scopes, cannotManage))
        expect(answer).not.toHaveProperty('upload_profiles')
        expect(answer.connection.tools).not.toContain('save_upload_profile')
      }
      expect(mocks.profiles).not.toHaveBeenCalled()
      expect(mocks.tagNames).not.toHaveBeenCalled()
    })

    it('are listed with their settings whenever save_upload_profile may be called by a token that is not bound, and only then', async () => {
      for (const [scopes, permissions] of [
        [['account:write'], DEFAULT_PERMISSIONS],
        [EVERY_SCOPE, DEFAULT_PERMISSIONS],
        [EVERY_SCOPE, ['administrator']],
        [FILE_AND_LINK_SCOPES, ['administrator']],
        [['account:write'], ['profile.update']],
        [[], ['administrator']],
      ] as const) {
        const answer = await getAccount(principal([...scopes], permissions))
        const saves = answer.connection.tools.includes('save_upload_profile')
        expect(
          answer.upload_profiles?.every((profile) => 'revision' in profile) ??
            false,
          `${scopes.join(' ')} with ${permissions.join(' ')}`
        ).toBe(saves)
      }
    })

    it('are an empty list for an account that has none, and read no tags', async () => {
      mocks.profiles.mockResolvedValue([])
      const answer = await getAccount(principal(['account:write']))
      expect(answer.upload_profiles).toEqual([])
      expect(mocks.tagNames).not.toHaveBeenCalled()
    })
  })

  describe('settings', () => {
    it('are answered to a connection that may change them, as update_profile answers them', async () => {
      const answer = await getAccount(principal(['account:write']))
      expect(answer.settings).toEqual(settings)
      // The row is read as the connection's own account.
      expect(mocks.user).toHaveBeenCalledWith({
        where: { id: 'user-1' },
        select: {
          name: true,
          vanityId: true,
          randomizeFileUrls: true,
          defaultFileExpiration: true,
          defaultFileExpirationAction: true,
          image: true,
          preferences: true,
        },
      })
      // The permission to change the profile is all the role needs.
      expect(
        (await getAccount(principal(['account:write'], ['profile.update'])))
          .settings
      ).toEqual(settings)
    })

    it('are one schema and one reader with update_profile, so the two cannot drift', () => {
      const update = profileTools.find(({ name }) => name === 'update_profile')!
      expect(update.output).toBe(accountSettingsSchema)
      expect(accountTools[0].output.shape.settings.unwrap()).toBe(
        accountSettingsSchema
      )
      expect(accountSettingsSchema.parse(settings)).toEqual(settings)
    })

    it.each<[string, string[], readonly string[]]>([
      ['without the scope', FILE_AND_LINK_SCOPES, DEFAULT_PERMISSIONS],
      ['without any scope', [], ['administrator']],
      [
        'whose role may not change the profile',
        EVERY_SCOPE,
        DEFAULT_PERMISSIONS.filter(
          (permission) => permission !== 'profile.update'
        ),
      ],
      [
        'whose role only manages upload profiles',
        ['account:write'],
        ['uploadProfiles.manage'],
      ],
    ])(
      'are not answered to a connection %s',
      async (_what, scopes, permissions) => {
        const answer = await getAccount(principal(scopes, permissions))
        expect(answer).not.toHaveProperty('settings')
        expect(answer.connection.tools).not.toContain('update_profile')
        const text = JSON.stringify(answer)
        for (const field of ['vanity_id', 'default_expiry', 'avatar_url'])
          expect(text).not.toContain(field)
      }
    )

    it('are answered whenever update_profile may be called, and only then', async () => {
      for (const [scopes, permissions] of [
        [['account:write'], DEFAULT_PERMISSIONS],
        [EVERY_SCOPE, ['administrator']],
        [FILE_AND_LINK_SCOPES, ['administrator']],
        [['account:write'], ['uploadProfiles.manage']],
        [['account:write'], ['profile.update']],
        [[], DEFAULT_PERMISSIONS],
      ] as const) {
        const answer = await getAccount(principal([...scopes], permissions))
        expect(
          'settings' in answer,
          `${scopes.join(' ')} with ${permissions.join(' ')}`
        ).toBe(answer.connection.tools.includes('update_profile'))
      }
    })

    it('are answered to a token bound to an upload profile too', async () => {
      const who = principal(['files:upload', 'account:write'])
      who.user.apiToken = {
        ...who.user.apiToken!,
        profileId: 'profile-private',
      }
      expect((await getAccount(who)).settings).toEqual(settings)
    })

    it('leave out what the account has not set, and read defaults for what was never saved', async () => {
      mocks.user.mockResolvedValue({
        ...accountRow,
        name: null,
        vanityId: null,
        randomizeFileUrls: false,
        defaultFileExpiration: 'DISABLED',
        defaultFileExpirationAction: 'DELETE',
        image: null,
        preferences: {},
      })
      expect((await getAccount(principal(['account:write']))).settings).toEqual(
        {
          randomize_file_urls: false,
          default_expiry: 'never',
          default_expiry_action: 'delete',
          theme_mode: 'inherit',
          embed: { mode: 'inherit', design: 'inherit' },
          personal_embeds: true,
        }
      )
    })

    it('give an avatar kept elsewhere its own address', async () => {
      mocks.user.mockResolvedValue({
        ...accountRow,
        image: 'https://cdn.example/avatars/user-1.jpg',
      })
      expect(
        (await getAccount(principal(['account:write']))).settings
      ).toMatchObject({ avatar_url: 'https://cdn.example/avatars/user-1.jpg' })
    })

    it('say when the instance uses one embed for every account', async () => {
      mocks.config.mockImplementation(async () => {
        const config = structuredClone(DEFAULT_CONFIG)
        config.settings.customization.published.sharing.personalEmbeds = false
        return config
      })
      expect(
        (await getAccount(principal(['account:write']))).settings
      ).toMatchObject({ personal_embeds: false })
    })

    it('are left out for an account whose row is gone', async () => {
      mocks.user.mockResolvedValue(null)
      const answer = await getAccount(principal(['account:write']))
      expect(answer).not.toHaveProperty('settings')
      expect(answer.account.id).toBe('user-1')
    })
  })

  describe('a token bound to an upload profile', () => {
    const bound = (
      scopes: string[],
      permissions: readonly string[] = DEFAULT_PERMISSIONS,
      profileId = 'profile-screens'
    ) => {
      const who = principal(scopes, permissions)
      who.user.apiToken = { ...who.user.apiToken!, profileId }
      return who
    }

    it('names the profile every upload will use, and lists no other', async () => {
      const answer = await getAccount(bound(['files:upload']))
      expect(answer.connection.upload_profile).toEqual({
        id: 'profile-screens',
        name: 'Screenshots',
      })
      expect(answer.upload_profiles).toEqual([
        { id: 'profile-screens', name: 'Screenshots', default: true },
      ])
      expect(mocks.profiles).toHaveBeenCalledExactlyOnceWith({
        where: { userId: 'user-1', id: 'profile-screens' },
        orderBy: { name: 'asc' },
        select: { id: true, name: true },
      })
      expect(JSON.stringify(answer)).not.toContain('profile-private')
    })

    it('does not mark the bound profile as the default when the account has another', async () => {
      const answer = await getAccount(
        bound(['files:upload'], DEFAULT_PERMISSIONS, 'profile-private')
      )
      expect(answer.connection.upload_profile).toEqual({
        id: 'profile-private',
        name: 'Private',
      })
      expect(answer.upload_profiles).toEqual([
        { id: 'profile-private', name: 'Private' },
      ])
    })

    it.each<[string, string[], readonly string[]]>([
      [
        'whose role does not manage profiles',
        ['files:upload'],
        ['files.upload'],
      ],
      ['without the upload scope', ['files:read'], DEFAULT_PERMISSIONS],
      ['without any scope', [], DEFAULT_PERMISSIONS],
    ])(
      'still says it is bound, by ID alone, for a connection %s',
      async (_what, scopes, permissions) => {
        const answer = await getAccount(bound(scopes, permissions))
        // The binding is a fact about the token; the name is the list's to give.
        expect(answer.connection.upload_profile).toEqual({
          id: 'profile-screens',
        })
        expect(answer).not.toHaveProperty('upload_profiles')
        expect(mocks.profiles).not.toHaveBeenCalled()
      }
    )

    it('names a bound profile that no longer exists by its ID, and lists nothing', async () => {
      const answer = await getAccount(
        bound(['files:upload'], DEFAULT_PERMISSIONS, 'profile-deleted')
      )
      expect(answer.connection.upload_profile).toEqual({
        id: 'profile-deleted',
      })
      expect(answer.upload_profiles).toEqual([])
    })

    it('is not mentioned for a token that is not bound', async () => {
      const answer = await getAccount(principal(EVERY_SCOPE))
      expect(answer.connection).not.toHaveProperty('upload_profile')
      expect(Object.keys(answer.connection).sort()).toEqual(['scopes', 'tools'])
      expect(mocks.profiles).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ where: { userId: 'user-1' } })
      )
    })
  })

  describe('a token with upload settings of its own', () => {
    const own = (
      scopes: string[],
      uploadOptions: Record<string, string> = { visibility: 'PRIVATE' }
    ) => {
      const who = principal(scopes)
      who.user.apiToken = { ...who.user.apiToken!, uploadOptions }
      return who
    }
    const names = [
      { id: 'profile-private', name: 'Private' },
      { id: 'profile-screens', name: 'Screenshots', default: true },
    ]

    it('says its upload settings are fixed, and is bound to no profile', async () => {
      const answer = await getAccount(own(['files:upload']))
      expect(answer.connection.upload_settings_fixed).toBe(true)
      expect(answer.connection).not.toHaveProperty('upload_profile')
      // The settings themselves are the owner's to read, not the token's.
      expect(JSON.stringify(answer)).not.toContain('PRIVATE')
    })

    it('says so for empty settings too, which a deleted profile leaves its tokens', async () => {
      const answer = await getAccount(own(['files:upload'], {}))
      expect(answer.connection.upload_settings_fixed).toBe(true)
    })

    it('is shown every profile by name alone, whatever it may change', async () => {
      // It may change no profile, and uploads over the default one.
      for (const scopes of [
        ['files:upload', 'account:write'],
        ['account:write'],
        EVERY_SCOPE,
      ]) {
        mocks.profiles.mockClear()
        const answer = await getAccount(own(scopes))
        expect(answer.upload_profiles, scopes.join(' ')).toEqual(names)
        expect(mocks.profiles).toHaveBeenCalledExactlyOnceWith({
          where: { userId: 'user-1' },
          orderBy: { name: 'asc' },
          select: { id: true, name: true },
        })
        expect(JSON.stringify(answer.upload_profiles)).not.toContain('revision')
      }
      expect(mocks.tagNames).not.toHaveBeenCalled()
      expect(mocks.folders).not.toHaveBeenCalled()
    })

    it('says so for a token bound to a profile as well', async () => {
      const who = principal(['files:upload'])
      who.user.apiToken = {
        ...who.user.apiToken!,
        profileId: 'profile-private',
      }
      const answer = await getAccount(who)
      expect(answer.connection).toMatchObject({
        upload_profile: { id: 'profile-private', name: 'Private' },
        upload_settings_fixed: true,
      })
    })

    it('is not mentioned for a token whose uploads are free, or for no token', async () => {
      for (const uploadOptions of [null, undefined]) {
        const who = principal(EVERY_SCOPE)
        who.user.apiToken = { ...who.user.apiToken!, uploadOptions }
        expect((await getAccount(who)).connection).not.toHaveProperty(
          'upload_settings_fixed'
        )
      }
      const session = principal(EVERY_SCOPE)
      delete session.user.apiToken
      expect((await getAccount(session)).connection).not.toHaveProperty(
        'upload_settings_fixed'
      )
    })
  })

  describe('tools', () => {
    const cases: [string, string[], readonly string[]][] = [
      ['no scope', [], DEFAULT_PERMISSIONS],
      [
        'the read-only scopes',
        ['files:read', 'files:content', 'urls:read'],
        DEFAULT_PERMISSIONS,
      ],
      [
        'read and upload',
        ['files:read', 'files:content', 'urls:read', 'files:upload'],
        DEFAULT_PERMISSIONS,
      ],
      ['every scope', EVERY_SCOPE, DEFAULT_PERMISSIONS],
      [
        'every scope and a role that only views files',
        EVERY_SCOPE,
        ['files.read'],
      ],
      ['every scope and a role that allows nothing', EVERY_SCOPE, []],
      ['every scope and an administrator', EVERY_SCOPE, ['administrator']],
      [
        'organizing without the role permission to edit files',
        ['files:organize'],
        ['folders.manage', 'tags.manage'],
      ],
    ]

    it.each(cases)(
      'lists exactly the tools the connection may call, with %s',
      async (_what, scopes, permissions) => {
        const who = principal(scopes, permissions)
        const answer = await getAccount(who)
        // What the access rule allows, in the catalog's order.
        expect(answer.connection.tools).toEqual(
          TOOL_NAMES.filter((name) => toolAllowed(name, who))
        )
        // And exactly what the server offers the same connection.
        const listed: { name: string }[] = (await rpc(who, 'tools/list')).tools
        expect([...answer.connection.tools].sort()).toEqual(
          listed.map((tool) => tool.name).sort()
        )
      }
    )

    describe('for a connection that may moderate', () => {
      const moderating: [string, string[], readonly string[]][] = [
        [
          'only moderate, reading and deleting',
          ['admin:content'],
          ['content.read', 'content.delete'],
        ],
        [
          'moderate and read its own files',
          ['admin:content', 'files:read', 'files:content', 'urls:read'],
          [...DEFAULT_PERMISSIONS, 'content.read'],
        ],
        [
          'moderate everything and use every scope',
          [...EVERY_SCOPE, 'admin:content'],
          [
            ...DEFAULT_PERMISSIONS,
            'content.read',
            'content.update',
            'content.delete',
          ],
        ],
      ]

      it.each(moderating)(
        'lists the tools of either mode, and names those it may use only on other accounts, when it may %s',
        async (_what, scopes, permissions) => {
          const who = principal(scopes, permissions)
          const answer = await getAccount(who)
          expect(answer.connection.tools).toEqual(
            TOOL_NAMES.filter((name) => toolListed(name, who))
          )
          const only = TOOL_NAMES.filter(
            (name) => toolListed(name, who) && !toolAllowed(name, who)
          )
          expect(answer.connection.moderator_only ?? []).toEqual(only)
          const listed: { name: string }[] = (await rpc(who, 'tools/list'))
            .tools
          expect([...answer.connection.tools].sort()).toEqual(
            listed.map((tool) => tool.name).sort()
          )
        }
      )

      it('says a moderator who holds nothing for its own account may use the content tools only on others', async () => {
        const answer = await getAccount(
          principal(['admin:content'], ['content.read', 'content.delete'])
        )
        expect(answer.connection.tools).toEqual([
          'get_account',
          'search_files',
          'get_file',
          'read_file',
          'create_download_url',
          'list_short_links',
          'delete_files',
          'delete_short_link',
        ])
        expect(answer.connection.moderator_only).toEqual([
          'search_files',
          'get_file',
          'read_file',
          'create_download_url',
          'list_short_links',
          'delete_files',
          'delete_short_link',
        ])
      })

      it('names nothing as moderator-only when every tool it lists also works on its own account', async () => {
        const answer = await getAccount(
          principal(
            ['admin:content', 'files:read', 'files:content', 'urls:read'],
            [...DEFAULT_PERMISSIONS, 'content.read']
          )
        )
        expect(answer.connection).not.toHaveProperty('moderator_only')
      })
    })

    const readTools = [
      'get_account',
      'search_files',
      'get_file',
      'summarize_files',
      'read_file',
      'create_download_url',
      'list_folders',
      'list_tags',
      'list_short_links',
      'export_account',
    ]

    it('lists the ten tools that only read for the read-only scopes', async () => {
      const answer = await getAccount(
        principal(['files:read', 'files:content', 'urls:read'])
      )
      expect(answer.connection.tools).toEqual(readTools)
    })

    it('lists fifteen tools for read and upload: uploads and archives on top', async () => {
      const answer = await getAccount(
        principal(['files:read', 'files:content', 'urls:read', 'files:upload'])
      )
      expect(answer.connection.tools).toEqual([
        ...readTools.slice(0, -1),
        'upload_file',
        'create_paste',
        'create_upload_url',
        'extract_archive',
        'create_archive',
        'export_account',
      ])
      expect(answer.connection.tools).toHaveLength(15)
    })

    it('lists all 36 tools of an account for every scope of one, and those that change it only with the scope for them', async () => {
      const everything = await getAccount(principal(EVERY_SCOPE))
      // Invites and administration come after them, each with its own scope.
      expect(everything.connection.tools).toEqual(
        TOOL_NAMES.slice(0, TOOL_NAMES.indexOf('list_invites'))
      )
      expect(everything.connection.tools).toHaveLength(36)
      const files = await getAccount(principal(FILE_AND_LINK_SCOPES))
      expect(
        everything.connection.tools.filter(
          (name) => !files.connection.tools.includes(name)
        )
      ).toEqual([...settingsTools, ...integrationTools])
      // Each scope alone opens its own.
      for (const [scope, tools] of [
        ['account:write', settingsTools],
        ['integrations:write', integrationTools],
      ] as const)
        expect((await getAccount(principal([scope]))).connection.tools).toEqual(
          ['get_account', ...tools]
        )
    })

    const settingsTools = [
      'update_profile',
      'save_upload_profile',
      'delete_upload_profile',
    ]
    const integrationTools = [
      'list_integrations',
      'save_api_token',
      'save_webhook',
      'delete_integration',
    ]

    it('always lists itself', async () => {
      expect((await getAccount(principal([], []))).connection.tools).toEqual([
        'get_account',
      ])
    })
  })

  describe('what the connection was not given', () => {
    const OWNER_GRANT =
      'The account owner can allow it in Flare under Profile, Integrations.'

    it('is every permission the role would let it use, with the tools each would add', async () => {
      const { connection } = await getAccount(principal([]))
      expect(connection.not_granted).toEqual([
        {
          permission: 'Upload files',
          scope: 'files:upload',
          tools: [
            'upload_file',
            'create_paste',
            'create_upload_url',
            'extract_archive',
            'create_archive',
          ],
        },
        {
          permission: 'Read files',
          scope: 'files:read',
          tools: [
            'search_files',
            'get_file',
            'summarize_files',
            'create_download_url',
            'list_folders',
            'list_tags',
            'export_account',
          ],
        },
        {
          permission: 'Read file contents',
          scope: 'files:content',
          tools: [
            'read_file',
            'create_download_url',
            'extract_archive',
            'create_archive',
            'export_account',
          ],
        },
        {
          permission: 'Organize files',
          scope: 'files:organize',
          tools: [
            'rename_file',
            'move_files',
            'tag_files',
            'set_file_expiry',
            'save_folder',
            'delete_folder',
            'save_tag',
            'delete_tag',
          ],
        },
        {
          permission: 'Change sharing',
          scope: 'files:share',
          tools: ['set_file_sharing', 'set_folder_sharing'],
        },
        {
          permission: 'Delete files',
          scope: 'files:delete',
          tools: ['delete_files'],
        },
        {
          permission: 'Read short links',
          scope: 'urls:read',
          tools: ['list_short_links', 'export_account'],
        },
        {
          permission: 'Manage short links',
          scope: 'urls:write',
          tools: [
            'create_short_link',
            'update_short_link',
            'delete_short_link',
          ],
        },
        {
          permission: 'Change account settings',
          scope: 'account:write',
          tools: [
            'update_profile',
            'save_upload_profile',
            'delete_upload_profile',
          ],
        },
        {
          permission: 'Manage tokens and webhooks',
          scope: 'integrations:write',
          tools: [
            'list_integrations',
            'save_api_token',
            'save_webhook',
            'delete_integration',
          ],
        },
      ])
      expect(connection.how_to_allow).toBe(OWNER_GRANT)
    })

    it('leaves out what it has, and what the role does not allow', async () => {
      const { connection } = await getAccount(
        principal(
          ['files:read', 'files:content'],
          ['files.read', 'files.upload', 'webhooks.manage']
        )
      )
      expect(connection.not_granted).toEqual([
        {
          permission: 'Upload files',
          scope: 'files:upload',
          // Pastes and extracting need more of the role than uploading does.
          tools: ['upload_file', 'create_upload_url', 'create_archive'],
        },
        {
          permission: 'Manage tokens and webhooks',
          scope: 'integrations:write',
          tools: ['list_integrations', 'save_webhook', 'delete_integration'],
        },
      ])
    })

    it.each<[string, string[], readonly string[]]>([
      ['it has every permission', EVERY_SCOPE, DEFAULT_PERMISSIONS],
      ['the role allows nothing', [], []],
    ])('says nothing when %s', async (_when, scopes, permissions) => {
      const { connection } = await getAccount(principal(scopes, permissions))
      expect(Object.keys(connection).sort()).toEqual(['scopes', 'tools'])
    })

    it.each<[string, string[], readonly string[]]>([
      ['no scope', [], DEFAULT_PERMISSIONS],
      ['no scope and an administrator', [], ['administrator']],
      [
        'one scope and a role that only views files',
        ['files:read'],
        ['files.read'],
      ],
      [
        'the scope that uploads and a role with half of the rest',
        ['files:upload'],
        ['files.upload', 'folders.manage', 'users.create', 'invites.create'],
      ],
    ])(
      'names exactly the tools that giving it all would add, with %s',
      async (_what, scopes, permissions) => {
        const { connection } = await getAccount(principal(scopes, permissions))
        const missing = connection.not_granted!
        const complete = await getAccount(
          principal(
            [...scopes, ...missing.map(({ scope }) => scope)],
            permissions
          )
        )
        expect(complete.connection).not.toHaveProperty('not_granted')
        expect(
          new Set([
            ...connection.tools,
            ...missing.flatMap(({ tools }) => tools),
          ])
        ).toEqual(new Set(complete.connection.tools))
      }
    )

    describe('for administration', () => {
      const administrator = (
        scopes: string[],
        signedIn = false
      ): AgentPrincipal => {
        const who = principal(scopes, ['administrator'])
        if (signedIn) {
          delete who.user.apiToken
          who.user.agentConnection = { id: 'c1', scopes }
        }
        return who
      }
      const TOKEN =
        'the account owner can create a new token that carries it in Flare under Profile, Integrations, since an existing token cannot be given it.'
      const SIGN_IN =
        'sign in to Flare again from your client and have the account owner tick it when asked, since an existing connection cannot be given it.'

      it('is listed to an administrator alone', async () => {
        const scopes = (answer: Account) =>
          answer.connection.not_granted?.map(({ scope }) => scope)
        expect(scopes(await getAccount(administrator(EVERY_SCOPE)))).toEqual([
          'invites:write',
          'admin:read',
          'admin:users',
          'admin:content',
          'admin:settings',
        ])
        expect(
          scopes(await getAccount(principal(EVERY_SCOPE, DEFAULT_PERMISSIONS)))
        ).toBeUndefined()
      })

      it('names moderation though every tool of it already works on its own account, and the reverse', async () => {
        const missing = async (scopes: string[], permissions: string[]) =>
          Object.fromEntries(
            (
              (await getAccount(principal(scopes, permissions))).connection
                .not_granted ?? []
            ).map(({ scope, tools }) => [scope, tools])
          )
        const role = ['files.read', 'content.read', 'content.delete']
        const others = [
          'search_files',
          'get_file',
          'read_file',
          'create_download_url',
          'list_short_links',
          'delete_files',
          'delete_short_link',
        ]
        expect(
          (await missing(EVERY_SCOPE, [...DEFAULT_PERMISSIONS, ...role]))[
            'admin:content'
          ]
        ).toEqual(others)
        // One that holds it alone can still be given the account's own files.
        expect(await missing(['admin:content'], role)).toMatchObject({
          'files:read': expect.arrayContaining(['search_files', 'get_file']),
          'files:content': expect.arrayContaining(['read_file']),
        })
        // A role that may only read other accounts' files is told of no more.
        expect(
          (await missing(EVERY_SCOPE, ['files.read', 'content.read']))[
            'admin:content'
          ]
        ).toEqual(others.slice(0, 5))
      })

      it.each([
        ['a token', false, TOKEN],
        ['a connection that signed in', true, SIGN_IN],
      ])(
        'says that %s cannot be given it later, and that it may be off',
        async (_what, signedIn, how) => {
          const without = await getAccount(administrator(EVERY_SCOPE, signedIn))
          expect(without.connection.how_to_allow).toBe(
            `${OWNER_GRANT} For a permission that starts with "admin:": If administration through MCP is off, an administrator must first turn it on in Settings; then ${how}`
          )
          // Holding one such scope proves that it is on.
          const withOne = await getAccount(
            administrator(
              [...EVERY_SCOPE, 'invites:write', 'admin:read'],
              signedIn
            )
          )
          expect(withOne.connection.how_to_allow).toBe(
            `For a permission that starts with "admin:": To grant it, ${how}`
          )
        }
      )
    })
  })

  describe('the instance', () => {
    it('is the public address links use, and the running version', async () => {
      const answer = await getAccount(principal([]))
      expect(answer.instance).toEqual({
        url: 'https://files.example.com',
        version: pkg.version,
      })
    })

    it("is the request's own address when no public address is set", async () => {
      vi.stubEnv('NEXTAUTH_URL', '')
      const answer = await getAccount(principal([]))
      expect(answer.instance.url).toBe('http://127.0.0.1:3000')
    })
  })

  it('holds nothing that identifies the credential or how the account signs in', async () => {
    const who = principal(EVERY_SCOPE)
    const text = JSON.stringify(await getAccount(who))
    expect(text).not.toContain(who.credentialKey)
    expect(text).not.toContain('"t1"')
    expect(text).not.toContain('urlId')
    expect(text).not.toContain('permissions')
    // The settings it answers are those update_profile can change, and
    // nothing about signing in is one of them.
    expect(text).toContain('"settings"')
    expect(text).not.toContain('alex@signin.example')
    expect(text).not.toContain('stored-password-hash')
    expect(text).not.toMatch(/email|password/i)
  })
})

describe('the account tools', () => {
  it('are get_account alone, which takes no arguments', () => {
    expect(accountTools.map((tool) => tool.name)).toEqual(['get_account'])
    expect(accountTools[0].input.parse({})).toEqual({})
    // When to call it is what an agent that finds no tool for a request needs.
    expect(accountTools[0].description).toMatch(
      /Call it when no tool seems to fit a request/
    )
    expect(accountTools[0].description).toMatch(
      /A connection that may change account settings also gets them as they stand, under `settings`, in the form update_profile answers\./
    )
    expect(accountTools[0].description).toMatch(
      /One that may change upload profiles gets each profile with its settings and `revision`/
    )
    expect(accountTools[0].description).toContain(
      'the permissions it lacks with the tools they would add'
    )
    expect(accountTools[0].description).not.toMatch(/[\u2013\u2014]/)
  })
})
