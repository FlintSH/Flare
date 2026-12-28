import { emailSettingsRoutes } from '@/lib/email/admin'
import { ADMIN_PERMISSIONS } from '@/lib/permissions/admin-actions'
import { dataJson, sessionRoutes } from '@/lib/utils/route-helpers'

export const emailAdminRoutes = (template: string) =>
  sessionRoutes(template, {
    ...emailSettingsRoutes,
    permission: ADMIN_PERMISSIONS.manageEmailSettings,
    respond: dataJson,
  })
