import { prisma } from '@/lib/database/prisma'
import { requireSession } from '@/lib/http/access'
import { readJson } from '@/lib/http/request'
import { routes } from '@/lib/http/route'
import {
  readUploadPreferences,
  saveUploadPreferences,
  uploadPreferencesSchema,
} from '@/lib/uploads/location/preference'

const api = routes('/api/profile/upload-preferences', {
  failure: { message: 'Upload settings could not be saved.' },
})

export const GET = api(async (request) => {
  const { session } = await requireSession(request)
  const user = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: { preferences: true },
  })
  return { data: readUploadPreferences(user?.preferences) }
})

export const PATCH = api(async (request) => {
  const { session } = await requireSession(request, 'files.upload')
  const preferences = await readJson(request, uploadPreferencesSchema, {
    limit: 1024,
  })
  return { data: await saveUploadPreferences(session.user.id, preferences) }
})
