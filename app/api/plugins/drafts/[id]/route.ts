import { requireSession } from '@/lib/http/access'
import { routes } from '@/lib/http/route'
import { ADMIN_PERMISSIONS } from '@/lib/permissions/admin-actions'
import { hasPermission } from '@/lib/permissions/catalog'
import { discardDraft } from '@/lib/plugins/drafts'

type Context = { params: Promise<{ id: string }> }

const api = routes('/api/plugins/drafts/[id]', {
  failure: { message: 'Failed to discard the draft' },
})

/**
 * Discard draft: takes it off Waiting for review. Nothing was installed.
 * Someone who suggests plugins withdraws only their own.
 */
export const DELETE = api(async (request, { params }: Context) => {
  const { user } = await requireSession(request, ADMIN_PERMISSIONS.writePlugins)
  await discardDraft(
    (await params).id,
    hasPermission(user, 'plugins.manage') ? undefined : user.id
  )
  return { success: true }
})
