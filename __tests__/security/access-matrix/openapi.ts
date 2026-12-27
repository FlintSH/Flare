import spec from '@/docs/site/public/openapi.json'
import { expect } from 'vitest'

import { checkResponse } from '../../integrations/openapi-assertions'
import { send } from './helpers'

const operations = Object.entries(spec.paths).flatMap(([path, item]) =>
  Object.entries(item).flatMap(([verb, operation]) =>
    'operationId' in operation
      ? [
          {
            method: verb.toUpperCase(),
            pattern: new RegExp(
              '^' + path.replace(/\{[^}]+\}/g, '[^/]+') + '$'
            ),
            id: operation.operationId,
            responses: operation.responses,
          },
        ]
      : []
  )
)

/** Send a valid request, then replay it without the credential or the role. */
export function tokenContract(token: string, revoked: string) {
  const replays = new Map<string, () => Promise<void>>()
  async function request(
    method: string,
    path: string,
    options: Parameters<typeof send>[2] = {},
    expected = 200
  ) {
    const route = operations.find(
      (op) => method === op.method && op.pattern.test(path.split('?')[0])
    )
    if (!route) throw new Error('Undocumented operation ' + method + ' ' + path)
    const check = async (credential: string, status: number) =>
      checkResponse(
        await send(method, path, { ...options, token: credential }),
        status,
        route.responses
      )
    const result = await check(token, expected)
    if (expected < 300 && !replays.has(route.id)) {
      await check(revoked, 401)
      replays.set(route.id, async () => {
        await check(token, 403)
      })
    }
    return result
  }
  async function checkRevokedRole() {
    expect([...replays.keys()].sort()).toEqual(
      operations.map((op) => op.id).sort()
    )
    for (const replay of replays.values()) await replay()
  }
  return { request, checkRevokedRole }
}
