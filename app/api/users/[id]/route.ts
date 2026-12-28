import { requireSession } from '@/lib/http/access'
import { routes } from '@/lib/http/route'
import { deleteAccount } from '@/lib/users/delete-account'

type Context = { params: Promise<{ id: string }> }

const api = routes('/api/users/[id]')

export const DELETE = api(async (request, { params }: Context) => {
  const { user } = await requireSession(request, 'users.delete')
  await deleteAccount(user.id, (await params).id, 'users.delete')
  return new Response(null, { status: 204 })
})
