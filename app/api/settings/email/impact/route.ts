import { emailPolicyImpact, readEmailDraft } from '@/lib/email/admin'
import { getEmailConfig, resolveEmailConfig } from '@/lib/email/config'

import { emailAdminRoutes } from '../_helpers'

const api = emailAdminRoutes('/api/settings/email/impact')

export const GET = api(async () => emailPolicyImpact(await getEmailConfig()))

export const POST = api(async ({ request }) => {
  const { config } = await readEmailDraft(request)
  // Policy impact reads only enablement and verification rules, never SMTP credentials.
  const { config: effective } = resolveEmailConfig(
    { ...config, smtp: { ...config.smtp, password: '' } },
    process.env,
    { decryptPassword: false }
  )
  return emailPolicyImpact(effective)
})
