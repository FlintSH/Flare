import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

import {
  ALLOWED_CORS_ORIGIN,
  EVIL_CORS_ORIGIN,
  MATRIX_ORIGIN,
  type MatrixWorld,
  createAgentAccessToken,
  createNamedToken,
  requireMatrixDatabaseUrl,
  resetMatrixDatabase,
  sessionFor,
} from './helpers'

const sessionMock = vi.hoisted(() => ({
  current: null as ReturnType<typeof sessionFor> | null,
}))
vi.mock('@/lib/auth', () => ({
  authOptions: {},
  getAccessSession: vi.fn(async () => sessionMock.current),
}))
vi.mock('@/lib/auth/server', () => ({
  getServerSession: vi.fn(async () => sessionMock.current),
}))

const databaseUrl = requireMatrixDatabaseUrl('mcp')
const suite = databaseUrl ? describe : describe.skip

vi.setConfig({ testTimeout: 30_000 })

suite.sequential('Access matrix: MCP server, admin tools, and OAuth', () => {
  let prisma: typeof import('@/lib/database/prisma').prisma
  let mcpRoute: typeof import('@/app/api/mcp/route')
  let transferRoute: typeof import('@/app/api/mcp/transfer/[ticket]/route')
  let oauthProtected: typeof import('@/app/.well-known/oauth-protected-resource/[[...resource]]/route')
  let oauthAuthServer: typeof import('@/app/.well-known/oauth-authorization-server/route')
  let oauthRegister: typeof import('@/app/api/oauth/register/route')
  let oauthAuthorize: typeof import('@/app/api/oauth/authorize/route')
  let oauthToken: typeof import('@/app/api/oauth/token/route')
  let oauthRevoke: typeof import('@/app/api/oauth/revoke/route')
  let configMod: typeof import('@/lib/config')
  let auditMod: typeof import('@/lib/audit')
  let world: MatrixWorld

  const ADMIN_TOKEN = 'flr_matrix_admin_mcp_token_0123456789abcdefgh'
  const MANAGER_TOKEN = 'flr_matrix_mgr_mcp_token_0123456789abcdefghij'
  const MOD_TOKEN = 'flr_matrix_mod_mcp_token_0123456789abcdefghij'
  const OWNER_TOKEN = 'flr_matrix_own_mcp_token_0123456789abcdefghij'
  const SCRIPT_TOKEN = 'flr_matrix_script_no_mcp_0123456789abcdefghij'
  const ADMIN_AGENT_BEARER = 'fla_matrix_admin_oauth_0123456789abcdefghijkl'

  beforeAll(async () => {
    vi.stubEnv('DATABASE_URL', databaseUrl!)
    vi.stubEnv('NEXTAUTH_URL', MATRIX_ORIGIN)
    vi.stubEnv(
      'NEXTAUTH_SECRET',
      'matrix-access-secret-of-at-least-32-characters-long'
    )
    vi.stubEnv('FLARE_CORS_ORIGINS', ALLOWED_CORS_ORIGIN)

    prisma = (await import('@/lib/database/prisma')).prisma
    configMod = await import('@/lib/config')
    auditMod = await import('@/lib/audit')
    mcpRoute = await import('@/app/api/mcp/route')
    transferRoute = await import('@/app/api/mcp/transfer/[ticket]/route')
    oauthProtected =
      await import('@/app/.well-known/oauth-protected-resource/[[...resource]]/route')
    oauthAuthServer =
      await import('@/app/.well-known/oauth-authorization-server/route')
    oauthRegister = await import('@/app/api/oauth/register/route')
    oauthAuthorize = await import('@/app/api/oauth/authorize/route')
    oauthToken = await import('@/app/api/oauth/token/route')
    oauthRevoke = await import('@/app/api/oauth/revoke/route')
    auditMod.configureAuditWriter(async () => {})
  })

  afterAll(async () => {
    await auditMod.auditSettled()
  })

  beforeEach(async () => {
    sessionMock.current = null
    world = await resetMatrixDatabase(prisma, {
      mcpEnabled: true,
      mcpAdministration: true,
    })

    const allAdminScopes = [
      'mcp',
      'files:read',
      'files:content',
      'files:organize',
      'files:share',
      'files:delete',
      'files:upload',
      'urls:read',
      'urls:write',
      'account:write',
      'integrations:write',
      'invites:write',
      'admin:read',
      'admin:users',
      'admin:content',
      'admin:settings',
    ]

    await createNamedToken(
      prisma,
      world.users.admin.id,
      ADMIN_TOKEN,
      allAdminScopes
    )
    await createNamedToken(
      prisma,
      world.users.manager.id,
      MANAGER_TOKEN,
      allAdminScopes
    )
    await createNamedToken(prisma, world.users.moderator.id, MOD_TOKEN, [
      'mcp',
      'admin:content',
    ])
    await createNamedToken(
      prisma,
      world.users.owner.id,
      OWNER_TOKEN,
      allAdminScopes
    )
    await createNamedToken(prisma, world.users.admin.id, SCRIPT_TOKEN, [
      'files:read',
      'admin:read',
    ])
    await createAgentAccessToken(
      prisma,
      world.users.admin.id,
      ADMIN_AGENT_BEARER,
      allAdminScopes.filter((s) => s !== 'mcp')
    )
  })

  async function mcpRpc(
    method: string,
    params: Record<string, unknown>,
    options: {
      bearer?: string
      origin?: string
      httpMethod?: 'POST' | 'GET' | 'DELETE'
    } = {}
  ) {
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    }
    if (options.bearer) headers.authorization = `Bearer ${options.bearer}`
    if (options.origin) headers.origin = options.origin

    const httpMethod = options.httpMethod ?? 'POST'
    const req = new Request(`${MATRIX_ORIGIN}/api/mcp`, {
      method: httpMethod,
      headers,
      ...(httpMethod === 'POST'
        ? {
            body: JSON.stringify({
              jsonrpc: '2.0',
              id: 1,
              method,
              params,
            }),
          }
        : {}),
    })
    const res =
      httpMethod === 'GET'
        ? await mcpRoute.GET(req)
        : httpMethod === 'DELETE'
          ? await mcpRoute.DELETE(req)
          : await mcpRoute.POST(req)
    const text = await res.text()
    let json: Record<string, unknown> | null = null
    try {
      json = JSON.parse(text)
    } catch {
      const dataLine = text.split('\n').find((l) => l.startsWith('data:'))
      if (dataLine) json = JSON.parse(dataLine.slice(5))
    }
    return { status: res.status, headers: res.headers, json, text }
  }

  async function callTool(
    name: string,
    args: Record<string, unknown>,
    bearer?: string
  ) {
    const res = await mcpRpc(
      'tools/call',
      { name, arguments: args },
      { bearer }
    )
    const result = res.json?.result as
      | {
          isError?: boolean
          structuredContent?: Record<string, unknown>
          content?: Array<{ type: string; text?: string }>
        }
      | undefined
    return {
      status: res.status,
      isError: Boolean(result?.isError || res.json?.error),
      structured: result?.structuredContent,
      text: result?.content?.[0]?.text ?? res.text,
    }
  }

  it('rejects anonymous, browser session, legacy upload token, and non-MCP named token on /api/mcp', async () => {
    // Anonymous
    const anon = await mcpRpc('tools/list', {})
    expect(anon.status).toBe(401)
    expect(anon.headers.get('www-authenticate')).toContain('resource_metadata=')

    // Browser session alone (even administrator) must never authenticate MCP
    sessionMock.current = sessionFor(world.users.admin, ['administrator'])
    const sess = await mcpRpc('tools/list', {})
    expect(sess.status).toBe(401)
    sessionMock.current = null

    // Legacy upload token
    const legacy = await mcpRpc(
      'tools/list',
      {},
      { bearer: world.users.admin.uploadToken }
    )
    expect(legacy.status).toBe(401)

    // Named token without mcp scope
    const script = await mcpRpc('tools/list', {}, { bearer: SCRIPT_TOKEN })
    expect(script.status).toBe(401)
    expect(script.headers.get('www-authenticate')).toContain('invalid_token')

    // Disallowed origin gets 403
    const evil = await mcpRpc(
      'tools/list',
      {},
      { bearer: ADMIN_TOKEN, origin: EVIL_CORS_ORIGIN }
    )
    expect(evil.status).toBe(403)

    // GET and DELETE return 405
    expect(
      (
        await mcpRpc(
          'tools/list',
          {},
          { bearer: ADMIN_TOKEN, httpMethod: 'GET' }
        )
      ).status
    ).toBe(405)
    expect(
      (
        await mcpRpc(
          'tools/list',
          {},
          { bearer: ADMIN_TOKEN, httpMethod: 'DELETE' }
        )
      ).status
    ).toBe(405)
  })

  it('hides /api/mcp, /api/mcp/transfer, and OAuth endpoints with 404 when MCP is disabled', async () => {
    await resetMatrixDatabase(prisma, {
      mcpEnabled: false,
      mcpAdministration: false,
    })

    expect(
      (await mcpRpc('tools/list', {}, { bearer: ADMIN_TOKEN })).status
    ).toBe(404)
    expect(
      (
        await mcpRoute.OPTIONS(
          new Request(`${MATRIX_ORIGIN}/api/mcp`, {
            method: 'OPTIONS',
            headers: { origin: ALLOWED_CORS_ORIGIN },
          })
        )
      ).status
    ).toBe(404)
    expect(
      (
        await transferRoute.GET(
          new Request(`${MATRIX_ORIGIN}/api/mcp/transfer/invalid`),
          { params: Promise.resolve({ ticket: 'invalid' }) }
        )
      ).status
    ).toBe(404)
    expect(
      (
        await oauthProtected.GET(
          new Request(`${MATRIX_ORIGIN}/.well-known/oauth-protected-resource`),
          { params: Promise.resolve({}) }
        )
      ).status
    ).toBe(404)
    expect(
      (
        await oauthAuthServer.GET(
          new Request(`${MATRIX_ORIGIN}/.well-known/oauth-authorization-server`)
        )
      ).status
    ).toBe(404)
    expect(
      (
        await oauthRegister.POST(
          new Request(`${MATRIX_ORIGIN}/api/oauth/register`, {
            method: 'POST',
            body: '{}',
          })
        )
      ).status
    ).toBe(404)
    expect(
      (
        await oauthAuthorize.GET(
          new Request(`${MATRIX_ORIGIN}/api/oauth/authorize`)
        )
      ).status
    ).toBe(404)
    expect(
      (
        await oauthToken.POST(
          new Request(`${MATRIX_ORIGIN}/api/oauth/token`, { method: 'POST' })
        )
      ).status
    ).toBe(404)
    expect(
      (
        await oauthRevoke.POST(
          new Request(`${MATRIX_ORIGIN}/api/oauth/revoke`, { method: 'POST' })
        )
      ).status
    ).toBe(404)
  })

  it('blocks all admin:* tools when mcpAdministration is off, even for tokens storing admin scopes', async () => {
    const current = await configMod.getConfig()
    await prisma.config.update({
      where: { key: 'flare_config' },
      data: {
        value: {
          ...current,
          settings: {
            ...current.settings,
            general: {
              ...current.settings.general,
              mcp: { enabled: true, administration: false },
            },
          },
        },
      },
    })

    for (const [tool, args] of [
      ['list_users', {}],
      ['get_user', { user: world.users.owner.id }],
      ['list_roles', {}],
      ['get_instance_settings', {}],
      ['search_audit_log', {}],
      ['create_user', { name: 'New', email: 'new@matrix.test' }],
      ['update_user', { user: world.users.owner.id, name: 'Changed' }],
      ['delete_user', { user: world.users.owner.id }],
      ['save_role', { name: 'TestRole' }],
      ['delete_role', { role: world.roles.moderator.id }],
      ['update_instance_settings', { credits: { show_footer: false } }],
      ['update_email_settings', { from_name: 'Test' }],
      ['send_test_email', { action: 'connection' }],
      ['update_instance_appearance', { action: 'save', brand: { name: 'X' } }],
      ['get_instance_status', {}],
      ['manage_search_index', { action: 'pause' }],
      ['retry_emails', {}],
      ['search_files', { account: world.users.owner.id }],
      ['create_download_url', { account: world.users.owner.id, matching: {} }],
    ] as const) {
      const res = await callTool(
        tool,
        args as Record<string, unknown>,
        ADMIN_TOKEN
      )
      expect(res.isError, `${tool} must fail when administration is off`).toBe(
        true
      )
      expect(res.text).toMatch(/Not allowed/i)
    }
  })

  it('blocks ordinary owner from all admin tools even when token holds admin scopes', async () => {
    for (const [tool, args] of [
      ['list_users', {}],
      ['get_user', { user: world.users.admin.id }],
      ['list_roles', {}],
      ['get_instance_settings', {}],
      ['search_audit_log', {}],
      ['create_user', { name: 'Bad', email: 'bad@matrix.test' }],
      ['update_user', { user: world.users.other.id, name: 'Pwn' }],
      ['delete_user', { user: world.users.other.id }],
      ['save_role', { name: 'BadRole' }],
      ['delete_role', { role: world.roles.moderator.id }],
      ['update_instance_settings', { credits: { show_footer: false } }],
      ['update_email_settings', { from_name: 'Bad' }],
      ['send_test_email', { action: 'connection' }],
      ['update_instance_appearance', { action: 'save', brand: { name: 'X' } }],
      ['get_instance_status', {}],
      ['manage_search_index', { action: 'pause' }],
      ['retry_emails', {}],
      ['search_files', { account: world.users.other.id }],
      ['create_download_url', { account: world.users.other.id, matching: {} }],
      ['list_short_links', { account: world.users.other.id }],
    ] as const) {
      const res = await callTool(
        tool,
        args as Record<string, unknown>,
        OWNER_TOKEN
      )
      expect(res.isError, `owner must be refused ${tool}`).toBe(true)
      expect(res.text).toMatch(/Not allowed/i)
    }
  })

  it('enforces role hierarchy and key-permission bans for delegated manager and admin', async () => {
    // Manager (pos 50) can list users, roles, settings (minus email), audit log
    expect((await callTool('list_users', {}, MANAGER_TOKEN)).isError).toBe(
      false
    )
    expect((await callTool('list_roles', {}, MANAGER_TOKEN)).isError).toBe(
      false
    )
    expect(
      (await callTool('search_audit_log', {}, MANAGER_TOKEN)).isError
    ).toBe(false)
    const mgrSettings = await callTool(
      'get_instance_settings',
      { sections: ['email'] },
      MANAGER_TOKEN
    )
    expect(mgrSettings.isError).toBe(true)
    expect(mgrSettings.text).toMatch(/settings\.email/i)

    // Manager reads how indexing is going and can pause it, without file names or emails
    const mgrIndex = await callTool(
      'get_instance_status',
      { sections: ['search_index'] },
      MANAGER_TOKEN
    )
    expect(mgrIndex.isError).toBe(false)
    expect(mgrIndex.structured?.search_index).toHaveProperty('accounts')
    expect(mgrIndex.structured?.search_index).not.toHaveProperty('failures')
    expect(
      (
        await callTool(
          'manage_search_index',
          { action: 'pause' },
          MANAGER_TOKEN
        )
      ).isError
    ).toBe(false)
    for (const [tool, args] of [
      ['get_instance_status', { sections: ['email_deliveries'] }],
      ['retry_emails', {}],
    ] as const) {
      const res = await callTool(tool, args, MANAGER_TOKEN)
      expect(res.isError, `manager must be refused ${tool}`).toBe(true)
      expect(res.text).toMatch(/settings\.email/i)
    }

    // Manager CANNOT edit or delete higher-ranked admin or security officer
    expect(
      (
        await callTool(
          'update_user',
          { user: world.users.admin.id, name: 'Hijack' },
          MANAGER_TOKEN
        )
      ).isError
    ).toBe(true)
    expect(
      (
        await callTool(
          'delete_user',
          { user: world.users.admin.id },
          MANAGER_TOKEN
        )
      ).isError
    ).toBe(true)
    expect(
      (
        await callTool(
          'save_role',
          { role: world.roles.secAdmin.id, name: 'Renamed' },
          MANAGER_TOKEN
        )
      ).isError
    ).toBe(true)

    // Manager CAN edit lower-ranked owner
    const editLower = await callTool(
      'update_user',
      { user: world.users.owner.id, name: 'Owen Updated' },
      MANAGER_TOKEN
    )
    expect(editLower.isError).toBe(false)

    // Even full Admin CANNOT grant key permissions via save_role, create_user, update_user, or create_invite
    expect(
      (
        await callTool(
          'save_role',
          { name: 'Escalate', permissions: ['administrator'] },
          ADMIN_TOKEN
        )
      ).isError
    ).toBe(true)
    expect(
      (
        await callTool(
          'save_role',
          { name: 'EscalateSec', permissions: ['settings.security'] },
          ADMIN_TOKEN
        )
      ).isError
    ).toBe(true)
    expect(
      (
        await callTool(
          'save_role',
          { name: 'EscalateMail', permissions: ['settings.email'] },
          ADMIN_TOKEN
        )
      ).isError
    ).toBe(true)
    expect(
      (
        await callTool(
          'update_user',
          { user: world.users.owner.id, roles: [world.roles.secAdmin.id] },
          ADMIN_TOKEN
        )
      ).isError
    ).toBe(true)
    expect(
      (
        await callTool(
          'create_invite',
          { roles: [world.roles.secAdmin.id] },
          ADMIN_TOKEN
        )
      ).isError
    ).toBe(true)

    // Admin CANNOT sign out or delete their own account through MCP
    expect(
      (
        await callTool(
          'update_user',
          { user: world.users.admin.id, sign_out: true },
          ADMIN_TOKEN
        )
      ).isError
    ).toBe(true)
    expect(
      (
        await callTool(
          'delete_user',
          { user: world.users.admin.id },
          ADMIN_TOKEN
        )
      ).isError
    ).toBe(true)

    // Admin OAuth connection works for admin read tools and never exposes secrets
    const oauthSettings = await callTool(
      'get_instance_settings',
      {},
      ADMIN_AGENT_BEARER
    )
    expect(oauthSettings.isError).toBe(false)
    expect(oauthSettings.text).not.toContain('accessKeyId')
  })

  it('enforces moderator mode boundaries (admin:content + content.* only)', async () => {
    const file = await prisma.file.create({
      data: {
        name: 'secret-note.txt',
        urlPath: `/${world.users.owner.urlId}/secret-note.txt`,
        mimeType: 'text/plain',
        size: 0.001,
        path: 'uploads/secret-note.txt',
        visibility: 'PRIVATE',
        userId: world.users.owner.id,
      },
    })

    // Moderator with admin:content + content.read can search and inspect owner's private file
    const modSearch = await callTool(
      'search_files',
      { account: world.users.owner.id },
      MOD_TOKEN
    )
    expect(modSearch.isError).toBe(false)
    expect(
      (modSearch.structured?.files as Array<{ id: string }>).some(
        (f) => f.id === file.id
      )
    ).toBe(true)

    // Moderator can download that file too, but not as one of their own
    const modDownload = await callTool(
      'create_download_url',
      { account: world.users.owner.id, files: [file.id] },
      MOD_TOKEN
    )
    expect(modDownload.isError).toBe(false)
    expect(modDownload.structured?.files).toBe(1)
    const ownDownload = await callTool(
      'create_download_url',
      { files: [file.id] },
      MOD_TOKEN
    )
    expect(ownDownload.isError).toBe(true)
    expect(ownDownload.text).toMatch(/Not allowed/i)

    // Moderator CANNOT call non-moderation tools with `account` (e.g., move_files, list_folders)
    const badMod = await callTool(
      'list_folders',
      { account: world.users.owner.id },
      MOD_TOKEN
    )
    expect(badMod.isError).toBe(true)
    expect(badMod.text).toMatch(/takes no "account"/i)

    // Moderator CANNOT call owner mode of search_files when token lacks files:read
    const modOwn = await callTool('search_files', {}, MOD_TOKEN)
    expect(modOwn.isError).toBe(true)

    // Moderator CANNOT access user management or settings tools
    expect((await callTool('list_users', {}, MOD_TOKEN)).isError).toBe(true)
    expect(
      (await callTool('get_instance_settings', {}, MOD_TOKEN)).isError
    ).toBe(true)
    expect((await callTool('get_instance_status', {}, MOD_TOKEN)).isError).toBe(
      true
    )
  })

  it('keeps tokens, webhooks, agents and files named by ID to their own account, even for an administrator', async () => {
    const { id: userId } = world.users.other
    const token = await createNamedToken(
      prisma,
      userId,
      'flr_matrix_other_token_0123456789abcdefghijk',
      ['files:upload']
    )
    const { connection } = await createAgentAccessToken(
      prisma,
      userId,
      'fla_matrix_other_agent_0123456789abcdefghijkl',
      ['files:read']
    )
    const webhook = await prisma.webhook.create({
      data: {
        userId,
        name: 'Their webhook',
        url: 'https://hooks.example.test/other',
        secret: 'sealed',
      },
    })
    const file = await prisma.file.create({
      data: {
        name: 'public.txt',
        urlPath: `/${world.users.other.urlId}/public.txt`,
        mimeType: 'text/plain',
        size: 0.001,
        path: 'uploads/public.txt',
        visibility: 'PUBLIC',
        userId,
      },
    })
    const theirs = () =>
      Promise.all([
        prisma.apiToken.findMany({ where: { userId } }),
        prisma.webhook.findMany({ where: { userId } }),
        prisma.agentConnection.findMany({ where: { userId } }),
      ])
    const before = await theirs()

    for (const bearer of [OWNER_TOKEN, ADMIN_TOKEN, ADMIN_AGENT_BEARER]) {
      const listed = await callTool('list_integrations', {}, bearer)
      expect(listed.isError).toBe(false)
      for (const { id } of [token, webhook, connection])
        expect(listed.text).not.toContain(id)

      for (const [tool, args] of [
        ['save_api_token', { token: token.id, new_secret: true }],
        ['save_api_token', { token: token.id, name: 'Mine now' }],
        ['save_webhook', { webhook: webhook.id, enabled: false }],
        ['save_webhook', { webhook: webhook.id, new_secret: true }],
        ['delete_integration', { token: token.id }],
        ['delete_integration', { webhook: webhook.id }],
        ['delete_integration', { agent: connection.id }],
        ['create_download_url', { files: [file.id] }],
      ] as const) {
        const res = await callTool(tool, args, bearer)
        expect(res.isError, `${tool} reached another account`).toBe(true)
        expect(res.text).toMatch(/matches|None of these/)
      }
    }
    expect(await theirs()).toEqual(before)
  })
})
