import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  everyone: [] as string[],
  people: [] as Array<{ id: string; name: string | null; email: string }>,
  findMany: vi.fn(),
  queued: [] as Array<Record<string, unknown>>,
  limitAfter: Infinity,
  enabled: true,
  warn: vi.fn(),
}))

vi.mock('@/lib/database/prisma', () => ({
  prisma: {
    role: {
      findUnique: async () => ({ permissions: mocks.everyone }),
    },
    user: {
      findMany: async (query: unknown) => {
        mocks.findMany(query)
        return mocks.people
      },
    },
    $transaction: async (work: (tx: unknown) => unknown) => work({}),
  },
}))
vi.mock('@/lib/email/config', () => ({
  getEmailConfig: async () => ({
    enabled: mocks.enabled,
    publicUrl: 'https://files.example.test',
    branding: {},
  }),
}))
vi.mock('@/lib/email/outbox', () => {
  class MailLimitError extends Error {}
  return {
    MailLimitError,
    enqueueMail: async (_tx: unknown, input: Record<string, unknown>) => {
      if (mocks.queued.length >= mocks.limitAfter) throw new MailLimitError()
      mocks.queued.push(input)
    },
  }
})
vi.mock('@/lib/logger', () => ({
  loggers: { plugins: { warn: mocks.warn } },
}))

const { notifyFailing } = await import('@/lib/plugins/notices')

const plugin = { id: 'p1', name: 'Post to Discord' }

describe('plugin notices', () => {
  beforeEach(() => {
    mocks.everyone = []
    mocks.people = [
      { id: 'u1', name: 'Alex Morgan', email: 'alex@example.test' },
      { id: 'u2', name: null, email: 'sam@example.test' },
    ]
    mocks.findMany.mockClear()
    mocks.queued = []
    mocks.limitAfter = Infinity
    mocks.enabled = true
    mocks.warn.mockClear()
  })

  it('emails each person who manages plugins, linking to the plugin', async () => {
    await notifyFailing(plugin, 'background')
    expect(mocks.queued.map((mail) => mail.recipient)).toEqual([
      'alex@example.test',
      'sam@example.test',
    ])
    expect(mocks.queued[0]).toMatchObject({
      userId: 'u1',
      purpose: 'plugin_failing',
      subject: expect.stringContaining('Post to Discord paused itself'),
      text: expect.stringContaining(
        'https://files.example.test/dashboard/plugins?plugin=p1'
      ),
    })
    expect(mocks.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        take: 25,
        where: expect.objectContaining({
          roles: {
            some: {
              permissions: { hasSome: ['plugins.manage', 'administrator'] },
            },
          },
        }),
      })
    )
  })

  it('names an upload check as failing', async () => {
    await notifyFailing(plugin, 'upload')
    expect(mocks.queued[0].subject).toContain('Post to Discord is failing')
  })

  it('says when only its actions paused themselves', async () => {
    await notifyFailing(plugin, 'actions')
    expect(mocks.queued[0]).toMatchObject({
      subject: 'Post to Discord’s actions paused themselves',
      text: expect.stringContaining('left out of file menus'),
    })
  })

  it('asks everyone with an address when Everyone may manage plugins', async () => {
    mocks.everyone = ['plugins.manage']
    await notifyFailing(plugin, 'upload')
    expect(mocks.findMany.mock.calls[0][0].where).toEqual({
      email: { not: null },
    })
  })

  it('stops at the daily cap without throwing', async () => {
    mocks.limitAfter = 1
    await expect(notifyFailing(plugin, 'upload')).resolves.toBeUndefined()
    expect(mocks.queued).toHaveLength(1)
    expect(mocks.warn).not.toHaveBeenCalled()
  })

  it('sends nothing without email', async () => {
    mocks.enabled = false
    await notifyFailing(plugin, 'upload')
    expect(mocks.queued).toEqual([])
  })
})
