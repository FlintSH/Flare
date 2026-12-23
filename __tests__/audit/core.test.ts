import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
  auditRequest,
  auditSettled,
  configureAuditWriter,
  recordAudit,
  recordAuditMany,
  setAuditActor,
  setAuditOutcome,
  setAuditTarget,
  setAuditTool,
  skipAuditSuccess,
} from '@/lib/audit'
import { auditContext } from '@/lib/audit/context'
import { auditQuerySchema, auditWhere } from '@/lib/audit/query'
import { sanitizeAuditDetails } from '@/lib/audit/sanitize'
import type { AuditInput, AuditVia } from '@/lib/audit/types'
import { loggers } from '@/lib/logger'
import { DEFAULT_PERMISSIONS, hasPermission } from '@/lib/permissions/catalog'

const { logged } = vi.hoisted(() => ({
  logged: [] as Record<string, unknown>[],
}))
// The real logger, writing here instead of to the terminal.
vi.mock('pino', async (load) => {
  const { default: pino } = await load<{ default: typeof import('pino') }>()
  const write = (line: string) => void logged.push(JSON.parse(line))
  return {
    default: Object.assign(
      (options: import('pino').LoggerOptions) => pino(options, { write }),
      { stdTimeFunctions: pino.stdTimeFunctions },
      { stdSerializers: pino.stdSerializers }
    ),
  }
})

const events: Record<string, unknown>[] = []
beforeEach(() => {
  events.length = 0
  logged.length = 0
  configureAuditWriter(async (event) => {
    events.push(event)
  })
})

/** A route body under the request audit, as the route kernel runs it. */
function withAuditRoute(
  handle: (request: Request) => Promise<Response>,
  options: {
    route?: string
    skipSuccess?: boolean
    via?: AuditVia
    tool?: string
  } = {}
) {
  return (request: Request) =>
    auditRequest(
      request,
      { ...options, route: options.route ?? '/api/test' },
      () => handle(request)
    )
}

describe('safe durable audit events', () => {
  it('keeps attempting later events when a single-writer adapter rejects one event', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const write = vi
      .fn()
      .mockRejectedValueOnce(new Error('unavailable'))
      .mockResolvedValue(undefined)
    configureAuditWriter(write)
    try {
      await recordAuditMany(
        [1, 2, 3].map((id) => ({
          action: 'file.delete',
          category: 'files',
          targetId: String(id),
        }))
      )
      expect(write.mock.calls.map(([event]) => event.targetId)).toEqual([
        '1',
        '2',
        '3',
      ])
      expect(error).toHaveBeenCalledOnce()
    } finally {
      error.mockRestore()
    }
  })

  it('flushes over a thousand sanitized events in bounded batches with the captured actor', async () => {
    const write = vi.fn()
    const writeMany = vi.fn(async (batch) => {
      events.push(...batch)
    })
    configureAuditWriter(write, writeMany)
    const pending: AuditInput[] = []
    await auditContext.run(
      {
        actorId: 'owner',
        actorName: 'Alex',
        requestId: 'request-bulk',
        pending,
      },
      () =>
        recordAuditMany(
          Array.from({ length: 1005 }, (_, index) => ({
            action: 'file.update',
            category: 'files',
            targetId: `file-${index}`,
            targetName: `report-${index}.pdf`,
            details: { after: { folderId: null, password: 'never-store' } },
          }))
        )
    )
    expect(write).not.toHaveBeenCalled()
    expect(writeMany).not.toHaveBeenCalled()
    await auditContext.run(
      { actorId: 'different-actor', tokenId: 'different-token' },
      () => recordAuditMany(pending)
    )
    expect(write).not.toHaveBeenCalled()
    expect(writeMany.mock.calls.map(([batch]) => batch.length)).toEqual([
      500, 500, 5,
    ])
    expect(events).toHaveLength(1005)
    expect(new Set(events.map((event) => event.targetId)).size).toBe(1005)
    expect(
      events.every(
        (event) =>
          event.actorId === 'owner' && event.requestId === 'request-bulk'
      )
    ).toBe(true)
    expect(events[1004]).toMatchObject({
      targetName: 'report-1004.pdf',
      details: { after: { folderId: null } },
    })
    expect(JSON.stringify(events)).not.toContain('never-store')
    expect(JSON.stringify(events)).not.toContain('different-token')
  })

  it('continues remaining batches after an audit outage without exposing input or database errors', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const writeMany = vi
      .fn()
      .mockRejectedValueOnce(new Error('private-database-url'))
      .mockResolvedValue(undefined)
    configureAuditWriter(vi.fn(), writeMany)
    try {
      await expect(
        recordAuditMany(
          Array.from({ length: 1001 }, (_, index) => ({
            action: 'file.delete',
            category: 'files',
            targetId: `file-${index}`,
          }))
        )
      ).resolves.toBeUndefined()
      expect(writeMany.mock.calls.map(([batch]) => batch.length)).toEqual([
        500, 500, 1,
      ])
      expect(error).toHaveBeenCalledOnce()
      expect(error.mock.calls.flat().join(' ')).not.toContain(
        'private-database-url'
      )
    } finally {
      error.mockRestore()
    }
  })

  it('retains the filename for failed uploads before a file ID exists', async () => {
    await withAuditRoute(async () => {
      setAuditTarget({ type: 'file', name: 'quarterly-report.pdf' })
      return new Response('Storage unavailable', { status: 503 })
    })(new Request('http://localhost/api/files', { method: 'POST' }))
    expect(events[0]).toMatchObject({
      targetType: 'file',
      targetName: 'quarterly-report.pdf',
      outcome: 'failure',
    })
    expect(events[0].targetId).toBeUndefined()
  })
  it('records private-file denials as denied while preserving the masked 404 response', async () => {
    const response = await withAuditRoute(async () => {
      setAuditOutcome('denied')
      return new Response('Not found', { status: 404 })
    })(new Request('http://localhost/api/files/hidden'))
    expect(response.status).toBe(404)
    expect(events[0]).toMatchObject({ outcome: 'denied', status: 404 })
  })

  it('can keep successful audit reads quiet without suppressing denied attempts', async () => {
    await withAuditRoute(async () => new Response(null), { skipSuccess: true })(
      new Request('http://localhost/api/audit')
    )
    // Nothing was queued for later either.
    await auditSettled()
    expect(events).toHaveLength(0)
    await withAuditRoute(async () => new Response(null, { status: 403 }), {
      skipSuccess: true,
    })(new Request('http://localhost/api/audit'))
    expect(events[0]).toMatchObject({ outcome: 'denied' })
  })
  it('allowlists metadata recursively and excludes payloads, credentials, content and raw errors', async () => {
    await recordAudit({
      action: 'file.update',
      category: 'files',
      targetName: 'invoice.pdf',
      details: {
        before: {
          name: 'old.pdf',
          password: 'secret',
          ocrText: 'private text',
          value: { smtp: 'secret' },
        },
        after: { name: 'invoice.pdf', visibility: 'PRIVATE' },
        body: { password: 'secret' },
        headers: { authorization: 'secret' },
        error: 'secret database URL',
        changedFields: ['password', 'visibility', 'invalid;secret'],
        authMethod: 'passkey',
        includesCurrent: false,
      },
    })
    expect(events[0].details).toEqual({
      before: { name: 'old.pdf' },
      after: { name: 'invoice.pdf', visibility: 'PRIVATE' },
      changedFields: ['password', 'visibility'],
      authMethod: 'passkey',
      includesCurrent: false,
    })
    expect(JSON.stringify(events)).not.toContain('secret')
    expect(events[0].actorName).toBe('System')
  })

  it('keeps the byte count an archive member read sends', async () => {
    await recordAudit({
      action: 'archive.member.read',
      category: 'archives',
      details: { name: 'notes/readme.txt', size: 4096, bytes: 1024 },
    })
    expect(events[0].details).toEqual({
      name: 'notes/readme.txt',
      size: 4096,
      bytes: 1024,
    })
  })

  it('bounds strings, arrays and nesting, and removes non-finite numbers', () => {
    expect(
      sanitizeAuditDetails({
        reason: `a\n${'b'.repeat(500)}`,
        size: Infinity,
        roleIds: Array.from({ length: 150 }, (_, index) => String(index)),
        before: {
          before: { before: { before: { before: { name: 'hidden' } } } },
        },
      })
    ).toEqual({
      reason: `a ${'b'.repeat(298)}`,
      roleIds: Array.from({ length: 100 }, (_, index) => String(index)),
      before: { before: { before: { before: { before: {} } } } },
    })
  })

  it('keeps concurrent actors isolated and correlates model events with request results', async () => {
    let releaseAlex!: () => void
    let releaseMorgan!: () => void
    const gates = {
      Alex: new Promise<void>((resolve) => {
        releaseAlex = resolve
      }),
      Morgan: new Promise<void>((resolve) => {
        releaseMorgan = resolve
      }),
    }
    const handler = withAuditRoute(
      async (request: Request) => {
        const name = request.headers.get('fixture-actor')!
        setAuditActor({ id: name, name })
        await gates[name as keyof typeof gates]
        await recordAudit({
          action: 'file.create',
          category: 'files',
          targetName: `${name}.pdf`,
        })
        return new Response(null, { status: 201 })
      },
      { route: '/api/files' }
    )
    const [alex, morgan] = ['Alex', 'Morgan'].map((name) =>
      handler(
        new Request('http://localhost/api/files?token=never-record', {
          method: 'POST',
          headers: { 'fixture-actor': name },
        })
      )
    )
    // Both actors are set before either request resumes; finish Morgan first.
    releaseMorgan()
    await morgan
    releaseAlex()
    await alex
    const created = events.filter((event) => event.action === 'file.create')
    expect(created.map((event) => [event.actorName, event.targetName])).toEqual(
      [
        ['Morgan', 'Morgan.pdf'],
        ['Alex', 'Alex.pdf'],
      ]
    )
    for (const event of created)
      expect(
        events.find(
          (other) =>
            other.action === 'http.post' && other.requestId === event.requestId
        )?.actorId
      ).toBe(event.actorId)
    expect(new Set(created.map((event) => event.requestId)).size).toBe(2)
    expect(JSON.stringify(events)).not.toContain('never-record')
  })

  it('supports zero-argument route bodies and identifies denied/error outcomes without response secrets', async () => {
    await withAuditRoute(
      async () => new Response('private permission context', { status: 403 }),
      { route: '/api/users/[id]' }
    )(new Request('http://localhost/api/users/raw-secret'))
    await expect(
      withAuditRoute(async () => {
        throw new Error('private stack')
      })(new Request('http://localhost/api/folders/share/secret-share-token'))
    ).rejects.toThrow('private stack')
    expect(events.map((event) => event.outcome)).toEqual(['denied', 'failure'])
    expect(events[0]).toMatchObject({
      route: '/api/users/[id]',
      actorName: 'Anonymous',
      status: 403,
    })
    expect(JSON.stringify(events)).not.toMatch(
      /private stack|private permission|secret-share-token|raw-secret/
    )
  })

  it('does not change application results when audit storage fails and logs no raw input', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    configureAuditWriter(async () => {
      throw new Error('secret database URL')
    })
    const response = await withAuditRoute(async () => new Response('done'))(
      new Request('http://localhost/api/files')
    )
    expect(await response.text()).toBe('done')
    // A read that succeeded is recorded after its response.
    await auditSettled()
    expect(error).toHaveBeenCalledOnce()
    expect(error.mock.calls.flat().join(' ')).not.toContain(
      'secret database URL'
    )
    error.mockRestore()
  })
})

describe('what an AI agent did', () => {
  const call = () => new Request('http://localhost/api/mcp', { method: 'POST' })
  const alex = {
    id: 'alex',
    name: 'Alex',
    tokenId: 'connection:laptop',
    agent: 'Claude Code',
  }

  it('is marked on every event of its request, with the agent and the tool', async () => {
    await withAuditRoute(
      async () => {
        setAuditActor(alex)
        await recordAudit({
          action: 'file.delete',
          category: 'files',
          targetName: 'draft.pdf',
          details: { size: 12 },
        })
        return new Response(null)
      },
      { route: '/api/mcp', via: 'mcp', tool: 'delete_files' }
    )(call())
    expect(events).toMatchObject([
      {
        action: 'file.delete',
        targetName: 'draft.pdf',
        actorName: 'Alex',
        via: 'mcp',
        details: { size: 12, agent: 'Claude Code', tool: 'delete_files' },
      },
      {
        action: 'http.post',
        actorName: 'Alex',
        via: 'mcp',
        details: { agent: 'Claude Code', tool: 'delete_files' },
      },
    ])
  })

  it('keeps its agent when the same credential is named again without one, and only then', async () => {
    const named = async (again: Parameters<typeof setAuditActor>[0]) => {
      events.length = 0
      await withAuditRoute(
        async () => {
          setAuditActor(alex)
          // As a share page's reader does, for a moderator's archive too.
          setAuditActor(again)
          return new Response(null)
        },
        { route: '/api/mcp', via: 'mcp', tool: 'read_file' }
      )(call())
      return events[0]
    }
    expect(
      await named({ id: 'alex', name: 'Alex', tokenId: alex.tokenId })
    ).toMatchObject({
      actorName: 'Alex',
      details: { agent: 'Claude Code', tool: 'read_file' },
    })
    for (const someone of [
      { id: 'sam', name: 'Sam', tokenId: 'another' },
      { id: 'sam', name: 'Sam' },
    ])
      expect((await named(someone)).details).not.toHaveProperty('agent')
  })

  it('is marked before anyone is known to have sent it', async () => {
    await withAuditRoute(async () => new Response(null, { status: 401 }), {
      route: '/api/mcp',
      via: 'mcp',
    })(call())
    expect(events[0]).toMatchObject({
      actorName: 'Anonymous',
      outcome: 'denied',
      via: 'mcp',
    })
    expect(events[0].details).not.toHaveProperty('agent')
  })

  it('names the tool of a transfer URL once the URL is known', async () => {
    await withAuditRoute(
      async () => {
        setAuditActor(alex)
        setAuditTool('create_upload_url')
        return new Response(null, { status: 201 })
      },
      { route: '/api/mcp/transfer/[ticket]', via: 'mcp' }
    )(call())
    expect(events[0]).toMatchObject({
      via: 'mcp',
      details: { agent: 'Claude Code', tool: 'create_upload_url' },
    })
  })

  it('stays apart from what a person did, also when both are written later', async () => {
    const pending: AuditInput[] = []
    const change = () =>
      recordAudit({ action: 'file.update', category: 'files' })
    await auditContext.run(
      { requestId: 'person', actorName: 'Alex', pending },
      change
    )
    await auditContext.run(
      {
        requestId: 'agent',
        actorName: 'Alex',
        via: 'mcp',
        agent: 'Claude Code',
        tool: 'rename_file',
        pending,
      },
      change
    )
    await auditContext.run(
      { via: 'mcp', agent: 'Another agent', tool: 'tag_files' },
      () => recordAuditMany(pending)
    )
    const [person, agent] = events
    expect(person).toMatchObject({ requestId: 'person', actorName: 'Alex' })
    expect(person.via).toBeUndefined()
    expect(person.details).toEqual({})
    expect(agent).toMatchObject({
      requestId: 'agent',
      via: 'mcp',
      details: { agent: 'Claude Code', tool: 'rename_file' },
    })
  })

  it('leaves out a step that is recorded when the whole is done, but not its refusal', async () => {
    const step = (status: number) =>
      withAuditRoute(
        async () => {
          skipAuditSuccess()
          return new Response(null, { status })
        },
        { route: '/api/mcp/transfer/[ticket]/parts', via: 'mcp' }
      )(call())
    await step(200)
    await auditSettled()
    expect(events).toHaveLength(0)
    await step(404)
    expect(events).toMatchObject([{ outcome: 'failure', status: 404 }])
  })

  it('is named on the log lines its request causes, and on no others', async () => {
    let requestId: string | undefined
    await withAuditRoute(
      async () => {
        requestId = auditContext.getStore()?.requestId
        setAuditActor(alex)
        loggers.files.info('File stored', { size: 12 })
        return new Response(null)
      },
      { route: '/api/mcp', via: 'mcp', tool: 'upload_file' }
    )(call())
    await withAuditRoute(async () => {
      setAuditActor({ id: 'alex', name: 'Alex' })
      loggers.files.info('File stored', { size: 12 })
      return new Response(null)
    })(new Request('http://localhost/api/files', { method: 'POST' }))
    loggers.files.info('Worker started')

    expect(logged).toHaveLength(3)
    expect(logged[0]).toMatchObject({
      msg: 'File stored',
      size: 12,
      via: 'mcp',
      agent: 'Claude Code',
      tool: 'upload_file',
      requestId,
    })
    expect(requestId).toBeTruthy()
    for (const line of logged.slice(1))
      for (const field of ['via', 'agent', 'tool', 'requestId'])
        expect(line).not.toHaveProperty(field)
  })
})

describe('audit filters and authorization contract', () => {
  it('defaults to 50 events and grants access only through explicit audit permission or Administrator', () => {
    expect(auditQuerySchema.parse({})).toEqual({ page: 1, limit: 50 })
    expect(DEFAULT_PERMISSIONS).not.toContain('audit.read')
    expect(
      hasPermission(
        { permissions: ['settings.read', 'content.read'] },
        'audit.read'
      )
    ).toBe(false)
    expect(hasPermission({ permissions: ['audit.read'] }, 'audit.read')).toBe(
      true
    )
    expect(
      hasPermission({ permissions: ['administrator'] }, 'audit.read')
    ).toBe(true)
  })
  it.each([
    { page: 0 },
    { page: 100001 },
    { page: 1.2 },
    { limit: 101 },
    { limit: 'x' },
    { q: 'a'.repeat(201) },
    { outcome: 'unknown' },
    { via: 'web' },
    { agent: 'a'.repeat(201) },
    { from: '2026-10-01' },
    { from: '2026-10-02T00:00:00Z', to: '2026-10-01T00:00:00Z' },
    { unexpected: 'field' },
  ])('rejects invalid or unbounded filters: %j', (query) => {
    expect(auditQuerySchema.safeParse(query).success).toBe(false)
  })
  it('combines filters with inclusive timestamps and a case-insensitive name/action search', () => {
    const where = auditWhere(
      auditQuerySchema.parse({
        q: 'invoice',
        actorId: 'actor-1',
        targetId: 'file-1',
        requestId: 'request-1',
        category: 'files',
        action: 'file.delete',
        outcome: 'failure',
        from: '2026-10-01T00:00:00Z',
        to: '2026-10-02T00:00:00Z',
      })
    )
    expect(where).toMatchObject({
      actorId: 'actor-1',
      targetId: 'file-1',
      requestId: 'request-1',
      category: 'files',
      action: 'file.delete',
      outcome: 'failure',
      createdAt: {
        gte: new Date('2026-10-01T00:00:00Z'),
        lte: new Date('2026-10-02T00:00:00Z'),
      },
    })
    expect(where.OR).toContainEqual({
      targetName: { contains: 'invoice', mode: 'insensitive' },
    })
  })

  it('finds what AI agents did, all of them or one by its exact name', () => {
    const where = (query: object) => auditWhere(auditQuerySchema.parse(query))
    expect(where({ via: 'mcp' })).toEqual({ via: 'mcp' })
    const one = {
      via: 'mcp',
      details: { path: ['agent'], equals: 'Claude Code' },
    }
    // Only what came through MCP names an agent, so the name implies it.
    expect(where({ agent: ' Claude Code ' })).toEqual(one)
    expect(where({ via: 'mcp', agent: 'Claude Code' })).toEqual(one)
    expect(where({ agent: 'Claude Code', outcome: 'denied' })).toEqual({
      ...one,
      outcome: 'denied',
    })
  })

  it('keeps the name of an agent and its tool as text of bounded length, and no other word about it', () => {
    expect(
      sanitizeAuditDetails({
        agent: `Claude\n${'e'.repeat(500)}`,
        tool: 'delete_files',
        arguments: { files: ['file-1'] },
        prompt: 'delete my drafts',
      })
    ).toEqual({ agent: `Claude ${'e'.repeat(293)}`, tool: 'delete_files' })
  })

  it('omits invalid dates and non-finite array numbers during audit detail sanitization', () => {
    expect(
      sanitizeAuditDetails({
        expiresAt: new Date(NaN),
        roleIds: ['admin', 1, Number.NaN, Number.POSITIVE_INFINITY, true],
      })
    ).toEqual({
      roleIds: ['admin', 1, true],
    })
  })
})
