import {
  configSchema,
  readConfig,
  readConfigFilePins,
  replaceConfig,
} from '@/lib/config'
import { isPinnedPath, valueAt } from '@/lib/config/portable'
import { lockRoleChanges } from '@/lib/database/locks'
import { prisma } from '@/lib/database/prisma'
import { HttpError } from '@/lib/http/errors'
import { parseInput, readJson } from '@/lib/http/request'
import { routes } from '@/lib/http/route'
import { loggers } from '@/lib/logger'
import { rateLimit, setupLimiter } from '@/lib/security/rate-limit'
import { setupSchema } from '@/lib/setup/schema'
import { isSetupComplete } from '@/lib/setup/status'
import { createAccount } from '@/lib/users/create-account'
import { hashAccountPassword } from '@/lib/users/credentials'

const api = routes('/api/setup', {
  invalid: (error) => {
    const issue = error.issues[0]
    return new HttpError(400, issue?.message || 'Validation failed', {
      body: { field: issue?.path?.join('.') || undefined },
    })
  },
  failure: { message: 'Failed to complete setup' },
  logger: loggers.startup,
})

export const POST = api(async (request) => {
  const limited = await rateLimit(request, setupLimiter)
  if (limited) return limited

  const validatedData = await readJson(request, setupSchema)

  const hashedPassword = await hashAccountPassword(validatedData.admin.password)

  // Account and settings succeed together. Serializing bootstrap also prevents
  // simultaneous setup requests from creating multiple initial administrators.
  const user = await prisma.$transaction(async (tx) => {
    // Account creation needs the role lock, which takes the settings lock first.
    await lockRoleChanges(tx)
    if (await isSetupComplete(tx))
      throw new HttpError(400, 'Setup already completed')
    const admin = await createAccount(tx, {
      name: validatedData.admin.name,
      email: validatedData.admin.email,
      password: hashedPassword,
      emailExempt: true,
    })
    if (!admin) throw new HttpError(400, 'Setup already completed')
    // The wizard's choices go onto what is saved, which a config file may
    // already have set before anyone ran setup. A setting the file pinned
    // keeps the file's value; the wizard shows it read only.
    const current = await readConfig(tx)
    const pinned = (await readConfigFilePins(tx))?.paths ?? []
    const keep = (path: string, chosen: unknown) =>
      isPinnedPath(pinned, path) ? valueAt(current.settings, path) : chosen
    const general = current.settings.general
    const initialConfig = parseInput(configSchema, {
      ...current,
      settings: {
        ...current.settings,
        general: {
          ...general,
          setup: { completed: true, completedAt: new Date() },
          storage: {
            ...general.storage,
            provider: validatedData.storage.provider,
            s3: validatedData.storage.s3,
          },
          registrations: {
            ...general.registrations,
            enabled: keep(
              'general.registrations.enabled',
              validatedData.registrations.enabled
            ),
            disabledMessage: keep(
              'general.registrations.disabledMessage',
              validatedData.registrations.disabledMessage || ''
            ),
          },
        },
      },
    })
    await replaceConfig(tx, initialConfig)
    return admin
  })

  return {
    success: true,
    user: {
      id: user.id,
      name: user.name,
      email: user.email,
    },
  }
})
