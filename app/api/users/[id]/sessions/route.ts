import { NextResponse } from 'next/server'

import { revokeSecuritySessions } from '@/lib/auth/security/service'
import { lockUserRow } from '@/lib/database/locks'
import { requireSession } from '@/lib/http/access'
import { HttpError } from '@/lib/http/errors'
import { routes } from '@/lib/http/route'
import { loggers } from '@/lib/logger'
import { mutateAccount } from '@/lib/permissions/account-mutations'

type Context = { params: Promise<{ id: string }> }

const api = routes('/api/users/[id]/sessions', {
  failure: { message: 'Internal Server Error' },
  logger: loggers.users,
})

export const DELETE = api(async (request, { params }: Context) => {
  const { user } = await requireSession(request, 'users.sessions')

  const { id } = await params

  await mutateAccount(user.id, id, 'users.sessions', async (tx) => {
    // Lock the target account row before deleting its challenges and revoking
    // connected agents, matching every other caller of revokeSecuritySessions.
    await lockUserRow(tx, id)
    const target = await tx.user.findUnique({
      where: { id },
      select: { id: true },
    })
    if (!target) throw new HttpError(404, 'User not found')
    await revokeSecuritySessions(tx, id)
  })

  return new NextResponse(null, { status: 204 })
})
