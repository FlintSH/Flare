import {
  emailDiagnostics,
  emailSettingsRoutes,
  readEmailDraft,
} from '@/lib/email/admin'
import { getEmailSettingsView, saveEmailConfig } from '@/lib/email/config'
import { requireSession } from '@/lib/http/access'
import { routes } from '@/lib/http/route'

const api = routes('/api/settings/email', emailSettingsRoutes)

const withDiagnostics = async (
  view: Awaited<ReturnType<typeof getEmailSettingsView>>
) => ({ ...view, diagnostics: await emailDiagnostics(view.config.enabled) })

export const GET = api(async (request) => {
  await requireSession(request, 'settings.email')
  return withDiagnostics(await getEmailSettingsView())
})

export const PUT = api(async (request) => {
  await requireSession(request, 'settings.email')
  const { config, ...options } = await readEmailDraft(request)
  return withDiagnostics(await saveEmailConfig(config, options))
})
