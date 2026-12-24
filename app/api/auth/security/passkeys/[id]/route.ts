import {
  passkeyName,
  proofSchema,
  securityRoutes,
  securityWrite,
} from '@/lib/auth/security/http'
import { changePasskey } from '@/lib/auth/security/passkeys'
import { routes } from '@/lib/http/route'

type Context = { params: Promise<{ id: string }> }

const api = routes('/api/auth/security/passkeys/[id]', securityRoutes)

export const DELETE = api(async (request, { params }: Context) => {
  const { session, body } = await securityWrite(request, proofSchema)
  return changePasskey(session, (await params).id, body)
})

export const PATCH = api(async (request, { params }: Context) => {
  const { session, body } = await securityWrite(
    request,
    proofSchema.extend({ name: passkeyName })
  )
  return changePasskey(session, (await params).id, body, body.name)
})
