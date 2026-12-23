import type { Prisma } from '@prisma/client'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { MaintenanceSnapshot } from '@/lib/maintenance/types'
import { ToolError } from '@/lib/mcp/tool'
import { statusTools } from '@/lib/mcp/tools/instance-status'
import type { Permission } from '@/lib/permissions/catalog'
import type {
  SearchIndexStatus,
  SearchIndexViewer,
} from '@/lib/search/visual/indexer'

import { type Caller, callTool, refused } from './tool-call'

type Check = (tx: Prisma.TransactionClient) => Promise<void>

const mocks = vi.hoisted(() => ({
  config: vi.fn(),
  failedMail: vi.fn(),
  diagnostics: vi.fn(),
  retry: vi.fn(),
  roleLock: vi.fn(),
  userLock: vi.fn(),
  snapshot: vi.fn(),
  index: vi.fn(),
  pause: vi.fn(),
  search: vi.fn(),
}))
vi.mock('@/lib/config', () => ({ getConfig: mocks.config }))
vi.mock('@/lib/database/prisma', () => ({
  prisma: { mailOutbox: { count: mocks.failedMail } },
}))
vi.mock('@/lib/database/locks', () => ({
  lockRoleChangesShared: mocks.roleLock,
  lockUserRow: mocks.userLock,
}))
vi.mock('@/lib/email/admin', () => ({ emailDiagnostics: mocks.diagnostics }))
vi.mock('@/lib/email/config', () => ({
  getEmailConfig: async () => ({ enabled: true }),
}))
vi.mock('@/lib/email/outbox', () => ({ retryMails: mocks.retry }))
vi.mock('@/lib/maintenance/health', () => ({
  getMaintenanceSnapshot: mocks.snapshot,
}))
vi.mock('@/lib/search/manage-index', () => ({
  indexExistingFiles: mocks.index,
  pauseIndexing: mocks.pause,
}))
vi.mock('@/lib/search/visual/indexer', () => ({
  searchIndexStatus: mocks.search,
}))

const snapshot = {
  storageProvider: 'local',
  attention: [
    {
      id: 'mail',
      severity: 'warning',
      title: '2 failed emails',
      detail: 'Check the SMTP settings.',
    },
  ],
  systems: {
    checks: [
      { id: 'database', label: 'Database', status: 'ok', summary: 'Connected' },
    ],
    disk: {
      trackedFilesBytes: 5_000_000_000,
      modelsBytes: 0,
      tempUploadsBytes: 12,
      localDiskFreeBytes: null,
      localDiskTotalBytes: null,
    },
    runtime: { flareVersion: '3.3.0', commit: null, uptimeSeconds: 60 },
  },
  queues: [
    {
      id: 'mail',
      label: 'Email',
      pending: 1,
      processing: 0,
      failed: 2,
      blocked: 0,
      oldestPendingAt: null,
    },
  ],
  lastScan: null,
} as unknown as MaintenanceSnapshot

/** As the real one answers: empty lists for what the viewer may not see. */
const searchStatus = ({ accounts, files }: SearchIndexViewer) =>
  ({
    visualSearch: {
      enabled: true,
      model: { status: 'ready' },
      files: 10,
      indexed: 6,
      unreadable: 1,
    },
    ocr: {
      enabled: false,
      model: { status: 'missing' },
      files: 8,
      read: 0,
      older: 0,
    },
    queued: 3,
    failed: 1,
    accounts: accounts
      ? [{ id: 'sam', name: 'Sam', email: 'sam@x.example', waiting: 3 }].map(
          (account) => ({ ...account, failed: 1 })
        )
      : [],
    failures: files
      ? [
          {
            fileId: 'f1',
            fileName: 'secret plan.png',
            error: 'Could not read it',
            retrying: false,
            at: '2026-12-23T10:00:00.000Z',
          },
        ]
      : [],
  }) as unknown as SearchIndexStatus

const switches = (ocr: boolean, visualSearch: boolean) =>
  mocks.config.mockResolvedValue({
    settings: {
      general: {
        ocr: { enabled: ocr },
        visualSearch: { enabled: visualSearch },
      },
    },
  })

const administrator: Caller = {
  scopes: ['admin:read', 'admin:users', 'admin:content', 'admin:settings'],
  permissions: ['administrator'],
}
const status = (args: object = {}, caller: Caller = administrator) =>
  callTool(statusTools, 'get_instance_status', args, caller)
const manage = (action: string, caller?: Caller) =>
  callTool(statusTools, 'manage_search_index', { action }, caller)
const retry = (args: object = {}, caller?: Caller) =>
  callTool(statusTools, 'retry_emails', args, caller)

beforeEach(() => {
  vi.resetAllMocks()
  switches(true, true)
  mocks.snapshot.mockResolvedValue(snapshot)
  mocks.search.mockImplementation(async (viewer) => searchStatus(viewer))
  mocks.diagnostics.mockResolvedValue({
    state: 'degraded',
    counts: { pending: 1, processing: 0, sent: 40, failed: 2 },
    recent: [
      {
        id: 'mail-1',
        purpose: 'reset',
        recipient: 's***@x.example',
        status: 'failed',
        attempts: 5,
        createdAt: new Date('2026-12-23T10:00:00.000Z'),
        sentAt: null,
        lastError: 'Connection refused',
      },
    ],
  })
})

describe('get_instance_status', () => {
  it('answers every section to an administrator, and one alone when named', async () => {
    const { structured } = await status()
    expect(structured).toMatchObject({
      health: {
        version: '3.3.0',
        needs_attention: [{ severity: 'warning', title: '2 failed emails' }],
        background_work: [{ name: 'Email', waiting: 1, failed: 2 }],
        storage: { provider: 'local', files_bytes: 5_000_000_000 },
      },
      search_index: { waiting: 3, failed: 1, visual_search: { done: 7 } },
      email_deliveries: { state: 'degraded', recent: [{ id: 'mail-1' }] },
    })
    mocks.snapshot.mockClear()
    expect(
      Object.keys((await status({ sections: ['search_index'] })).structured)
    ).toEqual(['search_index'])
    expect(mocks.snapshot).not.toHaveBeenCalled()
  })

  it('leaves out email deliveries for a role without them, and refuses them by name', async () => {
    const caller: Caller = { permissions: ['settings.read'] }
    expect(Object.keys((await status({}, caller)).structured)).toEqual([
      'health',
      'search_index',
    ])
    expect(
      await refused(
        status({ sections: ['health', 'email_deliveries'] }, caller),
        'denied'
      )
    ).toContain('settings.email')
    expect(mocks.diagnostics).not.toHaveBeenCalled()
  })

  it.each<[string, readonly string[], readonly Permission[], object]>([
    [
      'accounts, and no file names, without the scope that moderates',
      ['admin:read'],
      ['administrator'],
      { accounts: true, files: false },
    ],
    [
      'neither without a role for them',
      administrator.scopes!,
      ['settings.read'],
      { accounts: false, files: false },
    ],
    [
      'accounts to who may see people',
      ['admin:read'],
      ['settings.read', 'users.read'],
      { accounts: true, files: false },
    ],
    [
      'file names to who moderates content',
      ['admin:read', 'admin:content'],
      ['settings.read', 'content.read'],
      { accounts: false, files: true },
    ],
  ])('shows %s', async (_who, scopes, permissions, viewer) => {
    const { structured, sent } = await status({}, { scopes, permissions })
    const { accounts, files } = viewer as SearchIndexViewer
    // Left out, because an empty list would say that nobody's files wait.
    expect('accounts' in structured.search_index).toBe(accounts)
    expect('failures' in structured.search_index).toBe(files)
    expect(sent.includes('Sam')).toBe(accounts)
    expect(sent.includes('secret plan')).toBe(files)
    expect(sent).not.toContain('sam@x.example')
    expect(mocks.snapshot).toHaveBeenCalledWith(expect.objectContaining(viewer))
  })
})

describe('manage_search_index', () => {
  it('queues nothing while neither kind of search is on, but can still pause', async () => {
    switches(false, false)
    mocks.pause.mockResolvedValue(4)
    expect(await refused(manage('index_existing'))).toContain('both off')
    expect(mocks.index).not.toHaveBeenCalled()
    expect((await manage('pause')).structured).toMatchObject({
      action: 'pause',
      files: 4,
    })
  })

  it.each([
    ['index_existing', mocks.index],
    ['pause', mocks.pause],
  ])(
    'asks for the access again in the transaction of %s',
    async (action, service) => {
      switches(true, false)
      service.mockImplementation(async (check: Check) => {
        await check('the transaction' as never)
        return 2
      })
      const seen: unknown[] = []
      const { structured, audit } = await manage(action, {
        recheck: async (tx) => void seen.push(tx),
      })
      expect(seen).toEqual(['the transaction'])
      expect(structured).toMatchObject({ action, files: 2 })
      expect(audit).toMatchObject({ targetName: 'Search indexing' })
      await refused(
        manage(action, {
          recheck: async () => {
            throw new ToolError('This connection was disconnected.', 'denied')
          },
        }),
        'denied'
      )
    }
  )
})

describe('retry_emails', () => {
  /** What the outbox does: the messages it can send, after the last check. */
  const outbox = (sendable: readonly string[], more = false) =>
    mocks.retry.mockImplementation(
      async ({ ids }: { ids?: string[] }, check: Check) => {
        await check('the transaction' as never)
        return {
          queued: sendable.filter((id) => ids?.includes(id) ?? true),
          more,
        }
      }
    )
  const asked = () => mocks.retry.mock.calls.map(([what]) => what)

  it('sends the messages named, each once, and says which it could not', async () => {
    outbox(['a', 'b', 'c'])
    const { structured } = await retry({
      messages: ['a', 'expired', 'b', 'a'],
    })
    expect(asked()).toEqual([{ ids: ['a', 'expired', 'b'], limit: 100 }])
    expect(structured).toEqual({ queued: ['a', 'b'], refused: ['expired'] })
  })

  it('takes those that can still be sent when none are named, and says there are more', async () => {
    outbox(['a', 'b'], true)
    expect((await retry()).structured).toEqual({
      queued: ['a', 'b'],
      more: true,
    })
    expect(asked()).toEqual([{ ids: undefined, limit: 100 }])
    outbox(['a', 'b'])
    expect((await retry()).structured).toEqual({ queued: ['a', 'b'] })
  })

  it('asks for the access again where the messages are queued, under the locks it needs', async () => {
    outbox(['a'])
    const recheck = vi.fn(async () => {})
    await retry({}, { recheck })
    expect(recheck).toHaveBeenCalledExactlyOnceWith('the transaction')
    expect(mocks.userLock).toHaveBeenCalledExactlyOnceWith(
      'the transaction',
      'owner'
    )
    const order = [mocks.roleLock, mocks.userLock, recheck].map(
      (step) => step.mock.invocationCallOrder[0]
    )
    expect(order).toEqual(order.toSorted((left, right) => left - right))
    await refused(
      retry(
        {},
        {
          recheck: async () => {
            throw new ToolError('This connection was disconnected.', 'denied')
          },
        }
      ),
      'denied'
    )
  })

  it('is a failed call when nothing has failed or nothing can be sent again', async () => {
    outbox([])
    mocks.failedMail.mockResolvedValue(0)
    expect(await refused(retry())).toBe('No email has failed.')
    mocks.failedMail.mockResolvedValue(3)
    expect(await refused(retry())).toContain('expired or were replaced')
    expect(mocks.failedMail).toHaveBeenCalledWith({
      where: { status: 'failed' },
    })
    expect(await refused(retry({ messages: ['a', 'b'] }))).toContain('a, b')
    await expect(retry({ messages: [] })).rejects.toThrow()
    await expect(
      retry({
        messages: Array.from({ length: 101 }, (_, index) => `mail-${index}`),
      })
    ).rejects.toThrow()
  })
})
