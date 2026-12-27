import {
  DELETE as cancel,
  GET as inspect,
} from '@/app/api/files/chunks/[uploadId]/route'
import { POST as start } from '@/app/api/files/chunks/route'
import { POST as upload } from '@/app/api/files/route'
import {
  PATCH as changeLink,
  DELETE as removeLink,
} from '@/app/api/urls/[id]/route'
import { POST as createLink } from '@/app/api/urls/route'
import eventSchema from '@/docs/site/public/file-ready-event.schema.json'
import spec from '@/docs/site/public/openapi.json'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'

import { configureAuditWriter } from '@/lib/audit'
import { InvalidInput } from '@/lib/http/errors'
import { JSON_BODY_LIMIT } from '@/lib/http/request'
import { fileReadyPayload, testEventPayload } from '@/lib/integrations/webhooks'
import { shortLinkInputSchema } from '@/lib/links/schema'
import { S3_DIRECT_MAX_PART_BYTES } from '@/lib/uploads/chunks'
import { requestUploadOptions } from '@/lib/uploads/options'
import { uploadRequestOptionsSchema } from '@/lib/uploads/schema'

const account = vi.hoisted(() => vi.fn())
vi.mock('@/lib/auth/api-auth', () => ({ getAuthenticatedUser: account }))
vi.mock('@/lib/database/prisma', () => ({
  prisma: {
    shortenedUrl: { findUnique: async () => ({ userId: 'other' }) },
  },
}))

// Zod resolves local JSON Schema references under $defs.
function validator(schema: object) {
  const json = JSON.stringify({ ...schema, $defs: spec.components.schemas })
  return z.fromJSONSchema(
    JSON.parse(json.replaceAll('#/components/schemas/', '#/$defs/'))
  )
}

function checkExamples(value: unknown, path = '#') {
  if (!value || typeof value !== 'object') return
  if ('example' in value) {
    const schema = 'schema' in value ? value.schema : value
    if (!schema || typeof schema !== 'object') throw new Error(path)
    const result = validator(schema).safeParse(value.example)
    expect(result, path).toEqual({ success: true, data: value.example })
  }
  for (const [key, child] of Object.entries(value))
    checkExamples(child, `${path}/${key}`)
}

type Reply =
  | { $ref: string }
  | { content: { 'application/json': { schema: object } } }
  | { description: string }

async function checkError(
  response: Response,
  status: number,
  responses: Record<string, Reply>
) {
  expect(response.status).toBe(status)
  let reply = responses[status]
  expect(reply, `Missing HTTP ${status} response`).toBeDefined()
  if ('$ref' in reply) {
    const shared: Record<string, Reply> = spec.components.responses
    reply = shared[reply.$ref.split('/').at(-1)!]
  }
  if (!('content' in reply)) throw new Error(`Missing HTTP ${status} body`)
  const body = await response.json()
  expect(
    validator(reply.content['application/json'].schema).parse(body)
  ).toEqual(body)
  return body
}

function request(path: string, method: string, data?: unknown) {
  return new Request(`https://flare.test/api/${path}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  })
}

const { paths, components } = spec
const init = paths['/api/files/chunks'].post
const session = paths['/api/files/chunks/{uploadId}']
const create = paths['/api/urls'].post
const link = paths['/api/urls/{id}']

beforeEach(() => {
  configureAuditWriter(async () => {})
  account.mockResolvedValue({
    id: 'owner',
    credential: 'token',
    permissions: ['files.upload', 'links.create', 'links.delete'],
  })
})

describe('the named-token OpenAPI document', () => {
  it('validates every example against its published schema', () => {
    checkExamples(spec)
  })

  it('uses the requested ending and destination in the short-link example', () => {
    const body = shortLinkInputSchema.parse(
      create.requestBody.content['application/json'].example
    )
    expect(
      create.responses[200].content['application/json'].example.data
    ).toMatchObject({
      shortCode: body.code,
      targetUrl: body.url,
    })
  })

  it('applies the part-size ceiling when starting a chunk upload', async () => {
    const schema = validator(
      init.requestBody.content['application/json'].schema
    )
    const valid = {
      filename: 'report.pdf',
      mimeType: 'application/pdf',
      size: S3_DIRECT_MAX_PART_BYTES,
      partSize: S3_DIRECT_MAX_PART_BYTES,
    }
    expect(schema.parse(valid)).toEqual(valid)
    const large = { ...valid, partSize: valid.partSize + 1 }
    const response = await start(request('files/chunks', 'POST', large))
    expect(await checkError(response, 400, init.responses)).toEqual({
      error: 'Invalid upload options.',
    })
    expect(schema.safeParse(large).success).toBe(false)
  })

  it.each([
    ['UploadProfileHeader', 'UploadProfileQuery', 100],
    ['UploadFolderHeader', 'UploadFolderQuery', 128],
  ] as const)('uses the same ID limit for %s and %s', (header, query, max) => {
    for (const param of [
      components.parameters[header],
      components.parameters[query],
    ]) {
      const read = (id: string) => {
        const url = new URL('https://flare.test/api/files')
        const headers = new Headers()
        if (param.in === 'header') headers.set(param.name, id)
        else url.searchParams.set(param.name, id)
        return requestUploadOptions(new Request(url, { headers }))
      }
      const id = 'a'.repeat(max)
      const schema = validator(param.schema)
      expect(read(id)).toEqual({ [components.parameters[query].name]: id })
      expect(schema.parse(id)).toBe(id)
      expect(() => read(id + 'a')).toThrow(InvalidInput)
      expect.soft(schema.safeParse(id + 'a').success, param.name).toBe(false)
    }
  })

  it('accepts upload expirations with an offset and optional seconds', () => {
    const schema = validator(components.schemas.UploadExpiresAt)
    for (const expiresAt of [
      '2035-02-25T18:45+0200',
      '2035-02-25T18:45:00Z',
      '2035-02-25T18:45',
      '2035-02-29T18:45:00+02:00',
      '2035-02-25T18:45+2400',
      null,
    ]) {
      expect(schema.safeParse(expiresAt).success).toBe(
        uploadRequestOptionsSchema.safeParse({ expiresAt }).success
      )
    }
  })

  it('describes the paste header that triggers a separate permission check', async () => {
    const body = new FormData()
    body.set('file', new Blob(['hello'], { type: 'text/plain' }), 'hello.txt')
    const req = new Request('https://flare.test/api/files', {
      method: 'POST',
      headers: { 'X-Flare-Paste': 'true' },
      body,
    })
    const operation = paths['/api/files'].post
    expect(
      await checkError(await upload(req), 403, operation.responses)
    ).toEqual({
      error: 'You do not have permission to create pastes.',
    })
    expect(operation.parameters).toContainEqual(
      expect.objectContaining({ name: 'X-Flare-Paste', in: 'header' })
    )
  })

  it.each(['get', 'delete'] as const)(
    'describes an invalid session ID on %s',
    async (method) => {
      const run = method === 'get' ? inspect : cancel
      const response = await run(
        request('files/chunks/INVALID', method.toUpperCase()),
        {
          params: Promise.resolve({ uploadId: 'INVALID' }),
        }
      )
      expect(
        await checkError(response, 400, session[method].responses)
      ).toEqual({
        error: 'Invalid upload ID.',
      })
    }
  )

  it.each(['patch', 'delete'] as const)(
    'accepts both role and ownership refusals for %s on a link',
    async (method) => {
      const run = method === 'patch' ? changeLink : removeLink
      const call = () =>
        run(
          request(
            'urls/example',
            method.toUpperCase(),
            method === 'patch' ? { url: 'https://example.com' } : undefined
          ),
          { params: Promise.resolve({ id: 'example' }) }
        )
      const { responses } = link[method]
      account.mockResolvedValueOnce({
        id: 'owner',
        credential: 'token',
        permissions: [],
      })
      expect(await checkError(await call(), 403, responses)).toEqual({
        error: 'You do not have permission to perform this action.',
      })
      expect(await checkError(await call(), 403, responses)).toEqual({
        success: false,
        error: 'Unauthorized',
      })
    }
  )

  it.each(['post', 'patch'] as const)(
    'describes a short-link JSON body over the limit on %s',
    async (method) => {
      const body = { url: `https://example.com/${'x'.repeat(JSON_BODY_LIMIT)}` }
      const response =
        method === 'post'
          ? await createLink(request('urls', 'POST', body))
          : await changeLink(request('urls/example', 'PATCH', body), {
              params: Promise.resolve({ id: 'example' }),
            })
      const operation = method === 'post' ? create : link.patch
      expect(await checkError(response, 413, operation.responses)).toEqual({
        success: false,
        error: 'Request body is too large.',
      })
    }
  )

  it('validates real and test webhook payloads with the downloadable event schema', () => {
    const schema = validator(
      spec.webhooks.fileReady.post.requestBody.content['application/json']
        .schema
    )
    expect(components.schemas.FileReadyEvent).toEqual(eventSchema)
    const event = fileReadyPayload({
      id: 'file',
      name: 'example.pdf',
      mimeType: 'application/pdf',
      size: 1.5,
      visibility: 'PRIVATE',
      password: null,
      uploadedAt: new Date('2026-03-01T00:00:00Z'),
    })
    expect(event.data.sizeBytes).toBe(1572864)
    for (const payload of [event, testEventPayload()])
      expect(schema.parse(payload)).toEqual(payload)
  })
})
