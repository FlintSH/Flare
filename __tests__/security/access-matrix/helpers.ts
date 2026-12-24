import type { Prisma, PrismaClient } from '@prisma/client'
import bcrypt from 'bcryptjs'
import { randomUUID } from 'node:crypto'
import { vi } from 'vitest'

import { hashApiToken } from '@/lib/integrations/tokens'
import {
  ALL_PERMISSIONS,
  DEFAULT_PERMISSIONS,
  type Permission,
} from '@/lib/permissions/catalog'
import { EVERYONE_ROLE } from '@/lib/permissions/policy'

// The first import of the whole app can take long on a busy machine.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 })

export const MATRIX_ORIGIN = 'http://localhost:3190'
export const ALLOWED_CORS_ORIGIN = 'http://allowed.example.test'
export const EVIL_CORS_ORIGIN = 'http://evil.example.test'

/** The test file running in this process, as requireMatrixDatabaseUrl named it. */
let matrixFile = ''

/**
 * A URL ID unique to this test file, so files running in parallel never share
 * an upload directory: `own01` becomes `own01shares` in shares-links-pastes.
 */
export function matrixUrlId(base: string): string {
  return base + matrixFile.replace(/_/g, '')
}

/** The owner's URL ID, which names their upload directory. */
export const matrixOwnerUrlId = () => matrixUrlId('own01')

/**
 * The disposable database for one test file: `flare_access_matrix_test_<file>`
 * on the server `FLARE_ACCESS_MATRIX_DATABASE_URL` names. Each file resets its
 * own database, so the files can run in parallel.
 */
export function requireMatrixDatabaseUrl(file: string): string | null {
  matrixFile = file
  const raw = process.env.FLARE_ACCESS_MATRIX_DATABASE_URL
  if (!raw) return null
  const url = new URL(raw)
  if (
    !['postgres:', 'postgresql:'].includes(url.protocol) ||
    !['localhost', '127.0.0.1'].includes(url.hostname) ||
    url.pathname !== '/flare_access_matrix_test' ||
    !/^[a-z0-9_]+$/.test(file)
  ) {
    throw new Error(
      `Refusing to run access matrix tests against non-disposable DB: ${url.pathname}`
    )
  }
  url.pathname = `/flare_access_matrix_test_${file}`
  return url.toString()
}

let app: ReturnType<typeof import('@/server/app').createApp>

/** Call in beforeAll, after the environment is set. */
export async function loadMatrixApp() {
  app = (await import('@/server/app')).createApp()
}

/**
 * Sends one request through the real router. A write without a token carries
 * Flare's own Origin, as a browser's would; `origin: null` leaves it out.
 */
export async function send(
  method: string,
  path: string,
  options: {
    json?: unknown
    body?: BodyInit
    token?: string
    origin?: string | null
    headers?: Record<string, string>
  } = {}
) {
  const { json, token } = options
  const write = !['GET', 'HEAD', 'OPTIONS'].includes(method)
  const origin =
    options.origin === undefined && write && !token
      ? MATRIX_ORIGIN
      : options.origin
  const headers = new Headers(options.headers)
  if (origin) headers.set('origin', origin)
  if (token) headers.set('authorization', `Bearer ${token}`)
  if (json !== undefined) headers.set('content-type', 'application/json')
  const response = await app.request(
    new Request(MATRIX_ORIGIN + path, {
      method,
      headers,
      body: json === undefined ? options.body : JSON.stringify(json),
    })
  )
  // Many checks expect a route's own 404. The router's page must not pass as one.
  if (
    response.status === 404 &&
    response.headers.get('content-type')?.startsWith('text/html')
  )
    throw new Error(`No route answers ${method} ${path}`)
  return response
}

export async function status(...request: Parameters<typeof send>) {
  return (await send(...request)).status
}

export interface MatrixWorld {
  roles: {
    everyone: { id: string }
    admin: { id: string }
    manager: { id: string }
    moderator: { id: string }
    secAdmin: { id: string }
  }
  users: {
    admin: { id: string; email: string; urlId: string; uploadToken: string }
    manager: { id: string; email: string; urlId: string; uploadToken: string }
    moderator: { id: string; email: string; urlId: string; uploadToken: string }
    owner: { id: string; email: string; urlId: string; uploadToken: string }
    other: { id: string; email: string; urlId: string; uploadToken: string }
  }
  passwordHash: string
}

let cachedPasswordHash: string | null = null
async function demoPasswordHash() {
  return (cachedPasswordHash ??= await bcrypt.hash('Matrix-demo-only-2026!', 4))
}

export async function resetMatrixDatabase(
  prisma: PrismaClient,
  options: {
    everyonePermissions?: readonly Permission[]
    mcpEnabled?: boolean
    mcpAdministration?: boolean
  } = {}
): Promise<MatrixWorld> {
  await prisma.user.deleteMany()
  await prisma.oAuthClient.deleteMany()
  await prisma.authRateLimit.deleteMany()
  await prisma.auditEvent.deleteMany()
  await prisma.event.deleteMany()
  await prisma.invite.deleteMany()
  await prisma.role.deleteMany()
  await prisma.config.deleteMany()

  const passwordHash = await demoPasswordHash()

  const everyone = await prisma.role.create({
    data: {
      name: 'Everyone',
      description: 'Default base role',
      color: '#64748b',
      position: 0,
      systemKey: EVERYONE_ROLE,
      permissions: [...(options.everyonePermissions ?? DEFAULT_PERMISSIONS)],
    },
  })

  const adminRole = await prisma.role.create({
    data: {
      name: 'Admin',
      description: 'Full administrator',
      color: '#ef4444',
      position: 100,
      systemKey: 'administrator',
      permissions: [...ALL_PERMISSIONS],
    },
  })

  const managerRole = await prisma.role.create({
    data: {
      name: 'Delegated Manager',
      description: 'Delegated manager without key permissions',
      color: '#3b82f6',
      position: 50,
      permissions: [
        'users.read',
        'users.create',
        'users.update',
        'users.roles',
        'users.sessions',
        'users.delete',
        'roles.manage',
        'invites.create',
        'invites.manage',
        'settings.read',
        'settings.general',
        'settings.storage',
        'appearance.manage',
        'audit.read',
      ],
    },
  })

  const moderatorRole = await prisma.role.create({
    data: {
      name: 'Content Moderator',
      description: 'Moderates files and links only',
      color: '#f59e0b',
      position: 30,
      permissions: ['content.read', 'content.update', 'content.delete'],
    },
  })

  const secAdminRole = await prisma.role.create({
    data: {
      name: 'Security Officer',
      description: 'Holds settings.security key permission',
      color: '#8b5cf6',
      position: 60,
      permissions: ['settings.read', 'settings.security'],
    },
  })

  const makeUser = async (
    id: string,
    name: string,
    email: string,
    urlId: string,
    roleIds: string[] = []
  ) => {
    const uploadToken = `legacy-token-${id}-0123456789`
    await prisma.user.create({
      data: {
        id,
        name,
        email,
        urlId,
        password: passwordHash,
        uploadToken,
        emailVerified: new Date(),
        ...(roleIds.length
          ? { roles: { connect: roleIds.map((rid) => ({ id: rid })) } }
          : {}),
      },
    })
    return { id, email, urlId, uploadToken }
  }

  const admin = await makeUser(
    'matrix-admin',
    'Alice Admin',
    'admin@matrix.test',
    matrixUrlId('adm01'),
    [adminRole.id]
  )
  const manager = await makeUser(
    'matrix-manager',
    'Morgan Manager',
    'manager@matrix.test',
    matrixUrlId('mgr01'),
    [managerRole.id]
  )
  const moderator = await makeUser(
    'matrix-moderator',
    'Mina Moderator',
    'moderator@matrix.test',
    matrixUrlId('mod01'),
    [moderatorRole.id]
  )
  const owner = await makeUser(
    'matrix-owner',
    'Owen Owner',
    'owner@matrix.test',
    matrixOwnerUrlId()
  )
  const other = await makeUser(
    'matrix-other',
    'Olivia Other',
    'other@matrix.test',
    matrixUrlId('oth01')
  )

  const mcpEnabled = options.mcpEnabled ?? false
  const mcpAdministration = options.mcpAdministration ?? false

  const { DEFAULT_CONFIG } = await import('@/lib/config')
  const baseConfig = structuredClone(DEFAULT_CONFIG)
  baseConfig.settings.general.setup = {
    completed: true,
    completedAt: new Date(),
  }
  baseConfig.settings.general.registrations.enabled = false
  baseConfig.settings.general.ocr.enabled = false
  baseConfig.settings.general.visualSearch.enabled = false
  baseConfig.settings.general.mcp = {
    enabled: mcpEnabled,
    administration: mcpAdministration,
  }

  await prisma.config.create({
    data: {
      key: 'flare_config',
      value: baseConfig as unknown as Prisma.InputJsonValue,
    },
  })

  return {
    roles: {
      everyone,
      admin: adminRole,
      manager: managerRole,
      moderator: moderatorRole,
      secAdmin: secAdminRole,
    },
    users: { admin, manager, moderator, owner, other },
    passwordHash,
  }
}

export async function createNamedToken(
  prisma: PrismaClient,
  userId: string,
  secret: string,
  scopes: string[],
  options: {
    revokedAt?: Date
    expiresAt?: Date
  } = {}
) {
  return prisma.apiToken.create({
    data: {
      userId,
      name: `token-${secret.slice(-6)}`,
      hash: hashApiToken(secret),
      scopes,
      ...options,
    },
  })
}

export async function createAgentAccessToken(
  prisma: PrismaClient,
  userId: string,
  accessSecret: string,
  scopes: string[]
) {
  const client = await prisma.oAuthClient.create({
    data: {
      id: `flc_${randomUUID().replace(/-/g, '')}`,
      name: 'Matrix Test Agent',
      redirectUris: ['http://127.0.0.1/callback'],
    },
  })
  const connection = await prisma.agentConnection.create({
    data: {
      userId,
      clientId: client.id,
      clientName: client.name,
      redirectUri: 'http://127.0.0.1/callback',
      scopes,
    },
  })
  await prisma.agentToken.create({
    data: {
      connectionId: connection.id,
      accessHash: hashApiToken(accessSecret),
      refreshHash: hashApiToken(`flf_${accessSecret}`),
      accessExpiresAt: new Date(Date.now() + 3_600_000),
      refreshExpiresAt: new Date(Date.now() + 86_400_000),
      narrowed: false,
      scopes: [],
    },
  })
  return { client, connection }
}

export function sessionFor(
  user: { id: string; email: string; name?: string },
  permissions: readonly Permission[],
  options: { sessionId?: string } = {}
) {
  return {
    user: {
      id: user.id,
      email: user.email,
      name: user.name ?? user.id,
      permissions: [...permissions],
      sessionVersion: 1,
      sessionId: options.sessionId ?? `sess-${user.id}`,
      emailAccessRequired: false,
    },
  }
}
