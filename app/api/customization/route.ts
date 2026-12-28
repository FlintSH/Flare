import { getConfig } from '@/lib/config'
import { appearanceCommandSchema } from '@/lib/customization/schema'
import { saveAppearance } from '@/lib/customization/store'
import { everyIssue } from '@/lib/http/errors'
import { ADMIN_PERMISSIONS } from '@/lib/permissions/admin-actions'
import { hasPermission } from '@/lib/permissions/catalog'
import { dataJson, sessionRoutes } from '@/lib/utils/route-helpers'

const api = sessionRoutes('/api/customization', {
  invalid: everyIssue,
  respond: dataJson,
})

export const GET = api(async ({ user }) => {
  const { customization } = (await getConfig()).settings
  return hasPermission(user, 'appearance.manage')
    ? customization
    : { published: customization.published }
})

export const POST = api(({ body }) => saveAppearance(body), {
  permission: ADMIN_PERMISSIONS.manageAppearance,
  schema: appearanceCommandSchema,
  limit: 1_000_000,
  failure: {
    message:
      'Appearance could not be saved. Your live appearance is unchanged.',
  },
})
