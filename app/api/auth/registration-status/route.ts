import { getConfig } from '@/lib/config'
import { routes } from '@/lib/http/route'
import { isSetupComplete } from '@/lib/setup/status'

const api = routes('/api/auth/registration-status', {
  failure: { message: 'Internal server error' },
})

export const GET = api(async () => {
  try {
    const [config, setupComplete] = await Promise.all([
      getConfig(),
      isSetupComplete(),
    ])
    return {
      // Closed until setup has created the first administrator.
      enabled: setupComplete && config.settings.general.registrations.enabled,
      message: config.settings.general.registrations.disabledMessage,
    }
  } catch {
    return { enabled: false, message: 'Registration is currently unavailable.' }
  }
})
