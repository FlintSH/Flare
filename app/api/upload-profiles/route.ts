import { requireSession } from '@/lib/http/access'
import { parseInput, readJson } from '@/lib/http/request'
import { routes } from '@/lib/http/route'
import { RECIPE_MAX_BYTES } from '@/lib/uploads/defaults'
import { uploadProfileRoutes } from '@/lib/uploads/http'
import { listProfiles, saveProfileAndDefault } from '@/lib/uploads/profiles'
import { newProfileSchema } from '@/lib/uploads/schema'

const api = routes('/api/upload-profiles', uploadProfileRoutes)

export const GET = api(async (request) => {
  const { user } = await requireSession(request, 'uploadProfiles.manage')
  return Response.json({ data: await listProfiles(user) })
})

export const POST = api(async (request) => {
  const { user } = await requireSession(request, 'uploadProfiles.manage')
  const body = await readJson(request, { limit: RECIPE_MAX_BYTES })
  const { makeDefault, ...input } = parseInput(newProfileSchema(body), body)
  // With `makeDefault`, the profile is created and made the default together:
  // a name that is taken leaves the default as it was.
  const { profile } = await saveProfileAndDefault(user.id, {
    id: null,
    input,
    makeDefault,
  })
  return Response.json({ data: profile }, { status: 201 })
})
