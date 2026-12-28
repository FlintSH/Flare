import { POST as register } from '@/app/api/auth/register/route'
import { POST as scheduleExpiry } from '@/app/api/files/[id]/expiry/route'
import { POST as completeChunks } from '@/app/api/files/chunks/[uploadId]/complete/route'
import { POST as startChunks } from '@/app/api/files/chunks/route'
import { POST as moveFiles } from '@/app/api/files/folders/route'
import { POST as upload } from '@/app/api/files/route'
import { PATCH as tagFiles } from '@/app/api/files/tags/route'
import {
  DELETE as deleteFolder,
  PATCH as editFolder,
} from '@/app/api/folders/[id]/route'
import {
  POST as createFolder,
  GET as listFolders,
} from '@/app/api/folders/route'
import { POST as replaceUploadToken } from '@/app/api/profile/upload-token/route'
import { POST as setUp } from '@/app/api/setup/route'
import { POST as applyTag } from '@/app/api/tags/[id]/apply/route'
import {
  DELETE as deleteTag,
  PATCH as editTag,
} from '@/app/api/tags/[id]/route'
import { POST as createTag, GET as listTags } from '@/app/api/tags/route'
import { POST as shorten } from '@/app/api/urls/route'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  refuseApiCredentials,
  requireAccount,
  requireSession,
} from '@/lib/http/access'
import { readJson } from '@/lib/http/request'

const mocks = vi.hoisted(() => ({
  account: vi.fn(),
  accessSession: vi.fn(),
  anySession: vi.fn(),
  findUser: vi.fn(),
}))
vi.mock('@/lib/auth/api-auth', () => ({
  getAuthenticatedUser: mocks.account,
}))
vi.mock('@/lib/auth', () => ({
  getAccessSession: mocks.accessSession,
}))
vi.mock('@/lib/auth/server', () => ({ getServerSession: mocks.anySession }))
vi.mock('@/lib/database/prisma', () => ({
  prisma: { user: { findUnique: mocks.findUser } },
}))

const site = 'https://flare.test'
const signedIn = {
  id: 'owner',
  permissions: ['administrator'],
  credential: 'session',
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.stubEnv('NEXTAUTH_URL', site)
  mocks.account.mockResolvedValue(signedIn)
})
afterEach(() => vi.unstubAllEnvs())

let address = 0
/** Each request comes from its own address, so no rate limit is reached. */
function post(
  path: string,
  headers: Record<string, string>,
  body = '{}',
  method = 'POST'
) {
  return new Request(site + path, {
    method,
    headers: { 'x-real-ip': `198.51.100.${++address % 250}`, ...headers },
    body,
  })
}

const one = { params: Promise.resolve({ id: 'one' }) }
type Route = [
  route: string,
  handle: (request: Request) => Promise<Response>,
  readsJson: boolean,
]
const sessionWrites: Route[] = [
  ['POST /api/files', upload, false],
  ['POST /api/files/chunks', startChunks, true],
  [
    'POST /api/files/chunks/{id}/complete',
    (request) =>
      completeChunks(request, {
        params: Promise.resolve({ uploadId: 'upload' }),
      }),
    true,
  ],
  [
    'POST /api/files/{id}/expiry',
    (request) => scheduleExpiry(request, one),
    true,
  ],
  ['POST /api/urls', shorten, true],
  ['POST /api/profile/upload-token', replaceUploadToken, false],
  ['POST /api/files/folders', moveFiles, true],
  ['PATCH /api/files/tags', tagFiles, true],
  ['POST /api/folders', createFolder, true],
  ['PATCH /api/folders/{id}', (request) => editFolder(request, one), true],
  ['DELETE /api/folders/{id}', (request) => deleteFolder(request, one), false],
  ['POST /api/tags', createTag, true],
  ['PATCH /api/tags/{id}', (request) => editTag(request, one), true],
  ['DELETE /api/tags/{id}', (request) => deleteTag(request, one), false],
  ['POST /api/tags/{id}/apply', (request) => applyTag(request, one), false],
]

describe('writes the browser session authenticates', () => {
  it.each(sessionWrites)(
    '%s refuses other origins, including sibling subdomains',
    async (route, handle) => {
      const [method, path] = route.replace('{id}', 'one').split(' ')
      for (const headers of [
        { Origin: 'https://attacker.example', 'Sec-Fetch-Site': 'cross-site' },
        { Origin: 'https://other.flare.test', 'Sec-Fetch-Site': 'same-site' },
      ]) {
        const response = await handle(
          post(path, { ...headers, 'Content-Type': 'text/plain' }, '{}', method)
        )
        expect(response.status).toBe(403)
        expect((await response.json()).error).toBe(
          'Cross-origin requests are not allowed.'
        )
      }
    }
  )

  it.each(sessionWrites.filter(([, , readsJson]) => readsJson))(
    '%s refuses a body that is not JSON',
    async (route, handle) => {
      const [method, path] = route.replace('{id}', 'one').split(' ')
      for (const type of ['text/plain', 'application/x-www-form-urlencoded']) {
        const response = await handle(
          post(path, { Origin: site, 'Content-Type': type }, '{}', method)
        )
        expect(response.status).toBe(415)
        expect((await response.json()).error).toBe('Use application/json.')
      }
    }
  )

  it.each<Route>([
    ...sessionWrites,
    ['GET /api/folders', listFolders, false],
    ['GET /api/tags', listTags, false],
  ])('%s answers 401 when signed out', async (route, handle) => {
    mocks.account.mockResolvedValue(null)
    const [method, path] = route.replace('{id}', 'one').split(' ')
    const response = await handle(new Request(site + path, { method }))
    expect(response.status).toBe(401)
  })

  it('leaves token requests to the route, whatever their origin and body type', async () => {
    mocks.account.mockResolvedValue({ ...signedIn, credential: 'token' })
    const response = await shorten(
      post(
        '/api/urls',
        {
          Authorization: 'Bearer token',
          Origin: 'https://attacker.example',
          'Content-Type': 'text/plain',
        },
        '{'
      )
    )
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({
      success: false,
      error: 'Invalid JSON.',
    })
  })
})

describe('writes that need no session', () => {
  it.each<Route>([
    ['POST /api/setup', setUp, true],
    ['POST /api/auth/register', register, true],
  ])(
    '%s refuses JSON another site sends without a preflight',
    async (route, handle) => {
      const path = route.split(' ')[1]
      for (const headers of [
        { Origin: 'https://attacker.example', 'Sec-Fetch-Site': 'cross-site' },
        { Origin: 'https://other.flare.test', 'Sec-Fetch-Site': 'same-site' },
        { Origin: 'null', 'Sec-Fetch-Site': 'cross-site' },
      ]) {
        const response = await handle(
          post(path, { ...headers, 'Content-Type': 'text/plain' })
        )
        expect(response.status).toBe(415)
        expect((await response.json()).error).toBe('Use application/json.')
      }
      // Flare opened at an address other than NEXTAUTH_URL still gets an answer.
      const own = await handle(
        post(path, {
          Origin: 'http://192.0.2.7:3000',
          'Content-Type': 'application/json',
        })
      )
      expect(own.status).toBe(400)
      expect((await own.json()).error).toContain('expected')
    }
  )
})

describe('requireAccount', () => {
  it('refuses a session write from another origin after checking permissions', async () => {
    mocks.account.mockResolvedValue({ ...signedIn, permissions: [] })
    const write = post('/api/urls', { Origin: 'https://attacker.example' })
    await expect(requireAccount(write)).rejects.toMatchObject({
      status: 403,
      message: 'You do not have permission to perform this action.',
    })
  })

  it('reports the credential and checks only browser-session writes', async () => {
    for (const credential of ['token', 'upload-token']) {
      mocks.account.mockResolvedValue({ ...signedIn, credential })
      const write = post('/api/urls', {
        Authorization: 'Bearer token',
        Origin: 'https://attacker.example',
        'Content-Type': 'text/plain',
      })
      expect((await requireAccount(write)).credential).toBe(credential)
      expect(await readJson(write)).toEqual({})
    }
  })
})

describe('requireSession', () => {
  const session = { user: { id: 'owner', permissions: [], sessionVersion: 3 } }

  it('reads the restricted session only when pending email is allowed', async () => {
    mocks.anySession.mockResolvedValue(session)
    const read = new Request(`${site}/api/auth/email/status`)
    await expect(requireSession(read)).rejects.toMatchObject({
      status: 401,
      message: 'Authentication required',
    })
    expect(
      (await requireSession(read, undefined, { pendingEmail: true })).user.id
    ).toBe('owner')
  })

  it('reads the account row and refuses a session that ended since', async () => {
    mocks.accessSession.mockResolvedValue(session)
    const read = new Request(`${site}/api/files/archive`)
    mocks.findUser.mockResolvedValue({ id: 'owner', sessionVersion: 3 })
    expect(
      (await requireSession(read, undefined, { fresh: true })).account
    ).toEqual({ id: 'owner', sessionVersion: 3 })
    for (const row of [null, { id: 'owner', sessionVersion: 4 }]) {
      mocks.findUser.mockResolvedValue(row)
      await expect(
        requireSession(read, undefined, { fresh: true })
      ).rejects.toMatchObject({
        status: 401,
        message: 'Sign in again to continue.',
      })
    }
  })

  it('refuses API credentials before reading the session when asked to', async () => {
    mocks.accessSession.mockResolvedValue(session)
    const withToken = new Request(`${site}/api/files/archive`, {
      headers: { Authorization: 'Bearer flr_token' },
    })
    expect((await requireSession(withToken)).user.id).toBe('owner')
    await expect(
      requireSession(withToken, undefined, { refuseApiCredentials: true })
    ).rejects.toMatchObject({
      status: 401,
      message: 'API credentials cannot authorize this request.',
    })
    expect(() => refuseApiCredentials(withToken)).toThrow(
      'API credentials cannot authorize this request.'
    )
  })

  it('requires any one of several permissions, then the origin of writes', async () => {
    mocks.accessSession.mockResolvedValue({
      user: { id: 'owner', permissions: ['invites.manage'] },
    })
    const write = post('/api/invites/invite', {
      Origin: 'https://attacker.example',
    })
    await expect(requireSession(write, 'invites.create')).rejects.toMatchObject(
      { status: 403, message: 'Permission denied' }
    )
    await expect(
      requireSession(write, ['invites.create', 'invites.manage'])
    ).rejects.toMatchObject({
      status: 403,
      message: 'Cross-origin requests are not allowed.',
    })
  })
})
