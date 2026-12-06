import { z } from 'zod'

import { getConfig } from '@/lib/config'
import { exportSettings } from '@/lib/config/portable'
import { importSettings } from '@/lib/config/settings-file'
import { lockRoleChanges } from '@/lib/database/locks'
import { prisma } from '@/lib/database/prisma'
import { requireSession } from '@/lib/http/access'
import { readJson } from '@/lib/http/request'
import { routes } from '@/lib/http/route'
import { loggers } from '@/lib/logger'
import { requireActorPermission } from '@/lib/permissions/server'

const api = routes('/api/settings/file', {
  failure: { message: 'Internal server error' },
  logger: loggers.config,
})

const importRequest = z.strictObject({
  document: z.unknown(),
  apply: z.boolean().default(false),
})

/** The portable settings as a file to download. */
export const GET = api(async (request) => {
  await requireSession(request, 'administrator', {
    refuseApiCredentials: true,
  })
  const document = exportSettings(await getConfig())
  return new Response(`${JSON.stringify(document, null, 2)}\n`, {
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': 'attachment; filename="flare-settings.json"',
      'Cache-Control': 'no-store',
    },
  })
})

/** What a settings file would change; with `apply`, saves it. */
export const POST = api(
  async (request) => {
    const { user } = await requireSession(request, 'administrator', {
      refuseApiCredentials: true,
    })
    const body = await readJson(request, importRequest, { limit: 256 * 1024 })
    return prisma.$transaction(async (tx) => {
      await lockRoleChanges(tx)
      await requireActorPermission(tx, user.id, 'administrator')
      return importSettings(tx, body.document, { apply: body.apply })
    })
  },
  {
    failure: {
      message: 'The settings file wasn’t imported. Please try again.',
    },
  }
)
