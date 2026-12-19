import {
  emailPolicyImpact,
  emailSettingsRoutes,
  readEmailDraft,
} from '@/lib/email/admin'
import { getEmailConfig, resolveEmailConfig } from '@/lib/email/config'
import { requireSession } from '@/lib/http/access'
import { routes } from '@/lib/http/route'
import { ADMIN_PERMISSIONS } from '@/lib/permissions/admin-actions'

const api = routes('/api/settings/email/impact', emailSettingsRoutes)

export const GET = api(async (request) => {
  await requireSession(request, ADMIN_PERMISSIONS.manageEmailSettings)
  return { data: await emailPolicyImpact(await getEmailConfig()) }
})

export const POST = api(async (request) => {
  await requireSession(request, ADMIN_PERMISSIONS.manageEmailSettings)
  const { config } = await readEmailDraft(request)
  // Policy impact reads only enablement and verification rules, never SMTP credentials.
  const { config: effective } = resolveEmailConfig(
    {
      ...config,
      smtp: { ...config.smtp, password: '' },
    },
    process.env,
    { decryptPassword: false }
  )
  return {
    data: await emailPolicyImpact(effective),
  }
})
