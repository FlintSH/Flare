import { POST as changeEmail } from '@/app/api/auth/email/change/route'
import { POST as enroll } from '@/app/api/auth/email/enroll/route'
import { hash } from 'bcryptjs'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { limitEmailRequest } from '@/lib/email/rate-limit'
import { DEFAULT_EMAIL_CONFIG } from '@/lib/email/schema'

const PASSWORD = 'the-right-password'
const OWNER = 'owner@example.test'
const state = vi.hoisted(() => ({
  password: '',
  sent: [] as string[],
  counts: new Map<string, number>(),
  requireOldEmail: false,
}))
// Every window stays open for the whole test.
vi.mock('@/lib/security/database-limit', () => ({
  consumeLimit: async (_: string, key: string, limit: number, wait: number) => {
    const count = (state.counts.get(key) ?? 0) + 1
    state.counts.set(key, count)
    return { allowed: count <= limit, resetsIn: wait }
  },
}))
vi.mock('@/lib/audit', async (original) => ({
  ...(await original<object>()),
  recordAudit: vi.fn(async () => {}),
}))
vi.mock('@/lib/auth/server', () => ({
  getServerSession: async () => ({
    user: { id: 'member', sessionVersion: 1, permissions: [] },
  }),
}))
vi.mock('@/lib/email/config', () => ({
  getEmailConfig: async () => ({
    ...DEFAULT_EMAIL_CONFIG,
    enabled: true,
    changes: { enabled: true, requireOldEmail: state.requireOldEmail },
  }),
}))
vi.mock('@/lib/email/account', async (original) => {
  const { assertFreshIdentity } = await import('@/lib/auth/security/service')
  const { prisma } = await import('@/lib/database/prisma')
  const { HttpError } = await import('@/lib/http/errors')
  const { getEmailConfig } = await import('@/lib/email/config')
  const { currentAddressMustVerify } = await import('@/lib/email/eligibility')
  const { claimEmail } = await import('@/lib/users/email-claim')
  type Account = Parameters<
    typeof import('@/lib/email/account').requestEmailChange
  >[0]
  // As the real ones do, without the settings, token and mail they write.
  const prove = ({ user, session }: Account, password?: string) =>
    assertFreshIdentity(user, { password }, session, { secondFactor: false })
  return {
    ...(await original<object>()),
    enrollEmail: async (account: Account, password?: string) => {
      await prove(account, password)
      state.sent.push(account.user.email!)
      return 'sent'
    },
    requestEmailChange: async (
      account: Account,
      email: string,
      password?: string
    ) => {
      await prove(account, password)
      if (email === account.user.email)
        throw new HttpError(400, 'Choose a different email address.')
      if (currentAddressMustVerify(account.user, await getEmailConfig()))
        throw new HttpError(
          400,
          'Your current email must be verified before changing it.'
        )
      if (!(await claimEmail(prisma as never, email, account.user.id)))
        throw new HttpError(400, 'This email address is unavailable.')
      state.sent.push(email)
      return 'sent'
    },
  }
})
vi.mock('@/lib/database/prisma', () => {
  const client = {
    $executeRaw: async () => 0,
    user: {
      findUnique: async () => ({
        id: 'member',
        email: 'member@example.test',
        password: state.password,
        sessionVersion: 1,
        passkeyRequired: false,
      }),
      findFirst: async (query: { where: { email: { equals: string } } }) =>
        query.where.email.equals === OWNER ? { id: 'owner' } : null,
    },
    $transaction: (run: (tx: unknown) => unknown) => run(client),
  }
  return { prisma: client }
})

let clients = 0
/** A request from a client address of its own, so only accounts and addresses are limited. */
const request = (body: object = {}) =>
  new Request('https://flare.example/api/auth/email/change', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-real-ip': `198.51.100.${++clients}`,
    },
    body: JSON.stringify(body),
  })

beforeAll(async () => {
  state.password = await hash(PASSWORD, 4)
})
beforeEach(() => {
  state.counts.clear()
  state.sent.length = 0
  state.requireOldEmail = false
  clients = 0
})

describe.each([
  ['verifying the address', enroll, {}, 'member@example.test'],
  ['changing the address', changeEmail, { email: 'new@example.test' }],
])('%s', (_label, route, body, recipient = 'new@example.test') => {
  it('sends the link at once after a mistyped password', async () => {
    const mistyped = await route(request({ ...body, password: 'mistyped' }))
    expect(mistyped.status).toBe(400)
    const response = await route(request({ ...body, password: PASSWORD }))
    expect(response.status).toBe(200)
    expect(state.sent).toEqual([recipient])
    // Now that a link was sent, the address waits.
    const again = await route(request({ ...body, password: PASSWORD }))
    expect(again.status).toBe(429)
    expect(again.headers.get('Retry-After')).toBe('60')
  })

  it('limits password attempts per account, whatever address they name', async () => {
    const statuses = []
    for (let attempt = 0; attempt < 21; attempt++)
      statuses.push(
        (
          await route(
            request({
              ...body,
              ...('email' in body && { email: `${attempt}@example.test` }),
              password: `guess-${attempt}`,
            })
          )
        ).status
      )
    expect(statuses).toEqual([...Array(20).fill(400), 429])
  })
})

it('keeps the mail allowance of an account whose address a member asks for', async () => {
  for (let attempt = 0; attempt < 6; attempt++) {
    const response = await changeEmail(
      request({ email: OWNER, password: PASSWORD })
    )
    expect(response.status).toBe(400)
    expect((await response.json()).error).toBe(
      'This email address is unavailable.'
    )
  }
  await expect(limitEmailRequest(request(), OWNER)).resolves.toBeUndefined()
})

it.each([
  ['the address the account already has', 'member@example.test', false],
  ['any address before the current one is verified', 'new@example.test', true],
])(
  'keeps the mail allowance when a member asks for %s',
  async (_label, email, requireOldEmail) => {
    state.requireOldEmail = requireOldEmail
    const refused = await changeEmail(request({ email, password: PASSWORD }))
    expect(refused.status).toBe(400)
    expect(state.sent).toEqual([])
    await expect(limitEmailRequest(request(), email)).resolves.toBeUndefined()
  }
)
