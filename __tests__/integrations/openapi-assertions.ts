import spec from '@/docs/site/public/openapi.json'
import { expect } from 'vitest'
import { z } from 'zod'

// Zod resolves local JSON Schema references under $defs.
export function validator(schema: object) {
  const json = JSON.stringify({ ...schema, $defs: spec.components.schemas })
  return z.fromJSONSchema(
    JSON.parse(json.replaceAll('#/components/schemas/', '#/$defs/'))
  )
}

type Reply =
  | { $ref: string }
  | { content: { 'application/json': { schema: object } } }
  | { description: string }

export async function checkResponse(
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
  if (status === 204) {
    expect(reply).not.toHaveProperty('content')
    expect(await response.text()).toBe('')
    return
  }
  expect(response.headers.get('content-type')).toMatch(/^application\/json\b/i)
  if (!('content' in reply)) throw new Error(`Missing HTTP ${status} body`)
  const body = await response.json()
  expect(
    validator(reply.content['application/json'].schema).parse(body)
  ).toEqual(body)
  return body
}
