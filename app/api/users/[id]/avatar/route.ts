import { requireSession } from '@/lib/http/access'
import { routes } from '@/lib/http/route'
import { removeAvatar } from '@/lib/users/avatar'

type Context = { params: Promise<{ id: string }> }

const api = routes('/api/users/[id]/avatar')

export const DELETE = api(async (request, { params }: Context) => {
  const { user: actor } = await requireSession(request, 'users.update')
  await removeAvatar(actor.id, (await params).id)
  return new Response(null, { status: 204 })
})
