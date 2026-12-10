import { requireSession } from '@/lib/http/access'
import { parseInput, readJson } from '@/lib/http/request'
import { routes } from '@/lib/http/route'
import { uploadProfileRoutes } from '@/lib/uploads/http'
import {
  createProfile,
  listProfiles,
  saveProfileAndDefault,
} from '@/lib/uploads/profiles'
import { RECIPE_MAX_BYTES, newProfileSchema } from '@/lib/uploads/schema'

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
  const profile = makeDefault
    ? (
        await saveProfileAndDefault(user.id, {
          id: null,
          input,
          makeDefault: true,
        })
      ).profile
    : await createProfile(user.id, input)
  return Response.json({ data: profile }, { status: 201 })
})
