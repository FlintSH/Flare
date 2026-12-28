import type { z } from 'zod'

import type { AuthenticatedUser } from '@/lib/auth/api-auth'
import type { Session } from '@/lib/auth/server'
import * as access from '@/lib/http/access'
import { readJson } from '@/lib/http/request'
import { apiResponse } from '@/lib/http/response'
import { type RouteContract, routes } from '@/lib/http/route'
import type { Permission } from '@/lib/permissions/catalog'

type ParamsOf<P> = P extends Record<string, string> ? P : undefined
type ContextOf<P> =
  P extends Record<string, string> ? { params: Promise<P> } : unknown
type SessionAuth = {
  permission?: Permission | readonly Permission[]
  pendingEmail?: boolean
  refuseApiCredentials?: boolean
  fresh?: boolean
}
type HandlerOpts<B> = Partial<RouteContract> & {
  schema?: z.ZodType<B>
  limit?: number
  before?: (request: Request) => unknown
}

export const noContent = () => new Response(null, { status: 204 })
export const dataJson = (data: unknown) => Response.json({ data })
export const created = (body: unknown) => Response.json(body, { status: 201 })

function makeRoutes<P, Auth, Extra extends object = object>(
  template: string,
  contract: RouteContract,
  authenticate: (request: Request, extra: Extra) => Promise<Auth>
) {
  const api = routes(
    template,
    contract.envelope === 'api' && !contract.respond
      ? { ...contract, respond: apiResponse }
      : contract
  )
  return function handler<B = undefined>(
    run: (
      ctx: Auth & { request: Request; params: ParamsOf<P>; body: B }
    ) => Promise<unknown> | unknown,
    options = {} as HandlerOpts<B> & Extra
  ) {
    const { schema, limit, before, ...overrides } = options
    return api<ContextOf<P>>(async (request, context) => {
      await before?.(request)
      const auth = await authenticate(request, options)
      const [params, body] = await Promise.all([
        context && typeof context === 'object' && 'params' in context
          ? (context as { params: Promise<P> }).params
          : undefined,
        schema
          ? readJson(
              request,
              schema,
              limit !== undefined ? { limit } : undefined
            )
          : undefined,
      ])
      return run({
        ...auth,
        request,
        params: params as ParamsOf<P>,
        body: body as B,
      })
    }, overrides)
  }
}

export const accountRoutes = <P = undefined>(
  template: string,
  contract: RouteContract = {}
) =>
  makeRoutes<P, { user: AuthenticatedUser }>(
    template,
    contract,
    async (request) => ({ user: await access.requireAccount(request) })
  )

export function sessionRoutes<P = undefined>(
  template: string,
  defaults: RouteContract & SessionAuth = {}
) {
  const {
    permission: basePerm,
    pendingEmail: basePending,
    refuseApiCredentials: baseRefuse,
    fresh: baseFresh,
    ...contract
  } = defaults
  return makeRoutes<
    P,
    { session: Session; user: Session['user'] },
    SessionAuth
  >(template, contract, (request, opts) => {
    const permission = opts.permission ?? basePerm
    const pendingEmail = opts.pendingEmail ?? basePending
    const refuseApiCredentials = opts.refuseApiCredentials ?? baseRefuse
    const fresh = opts.fresh ?? baseFresh
    if (fresh)
      return access.requireSession(request, permission, {
        pendingEmail,
        refuseApiCredentials,
        fresh: true,
      })
    return pendingEmail || refuseApiCredentials
      ? access.requireSession(request, permission, {
          pendingEmail,
          refuseApiCredentials,
          fresh: false,
        })
      : access.requireSession(request, permission)
  })
}
