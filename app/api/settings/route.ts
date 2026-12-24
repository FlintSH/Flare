import { PublicSettings } from '@/types/dto/settings'
import { z } from 'zod'

import {
  ConfigValidationError,
  FlareConfig,
  SETTINGS_NOT_SAVED,
  getConfig,
  isPlainObject,
} from '@/lib/config'
import { type SettingsPatch, patchSettings } from '@/lib/config/patch'
import { publicSettings, redactSettings } from '@/lib/config/views'
import { requireAccount, requireSession } from '@/lib/http/access'
import { HttpError } from '@/lib/http/errors'
import { readJson } from '@/lib/http/request'
import { apiResponse } from '@/lib/http/response'
import { routes } from '@/lib/http/route'
import { loggers } from '@/lib/logger'
import { hasPermission } from '@/lib/permissions/catalog'

const settingsPatch = z.object({ settings: z.unknown().optional() })

const api = routes('/api/settings', {
  envelope: 'api',
  // A body these routes can't read is answered like settings the schema refuses.
  invalid: () => new ConfigValidationError(),
  failure: { message: 'Internal server error' },
  logger: loggers.config,
})

export const GET = api(async (request) => {
  // Anyone may read the public projection, so a refused account is no error.
  const [user, config] = await Promise.all([
    requireAccount(request).catch((error: unknown) => {
      if (error instanceof HttpError) return null
      throw error
    }),
    getConfig(),
  ])
  if (
    !user ||
    !hasPermission(user, 'settings.read') ||
    user.credential !== 'session'
  )
    return apiResponse<PublicSettings>(publicSettings(config))
  return apiResponse<FlareConfig>(redactSettings(config))
})

export const PATCH = api(
  async (request) => {
    const { user } = await requireSession(request)
    const { settings } = await readJson(request, settingsPatch)
    if (!isPlainObject(settings))
      throw new HttpError(400, 'Choose settings to update')
    await patchSettings(user, settings as SettingsPatch)
    return apiResponse({ message: 'Settings updated successfully' })
  },
  { failure: { message: SETTINGS_NOT_SAVED } }
)
