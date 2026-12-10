import { z } from 'zod'

import { requireSession } from '@/lib/http/access'
import { readJson } from '@/lib/http/request'
import { routes } from '@/lib/http/route'
import { uploadProfileRoutes } from '@/lib/uploads/http'
import {
  deleteProfile,
  saveProfileAndDefault,
  updateProfile,
} from '@/lib/uploads/profiles'
import { uploadProfileInputSchema } from '@/lib/uploads/schema'

type Context = { params: Promise<{ id: string }> }
const updateSchema = uploadProfileInputSchema
  .extend({
    revision: z.string().datetime(),
    makeDefault: z.boolean().optional(),
  })
  .strict()

const api = routes('/api/upload-profiles/[id]', uploadProfileRoutes)

export const PUT = api(async (request, { params }: Context) => {
  const { user } = await requireSession(request, 'uploadProfiles.manage')
  const [{ id }, { revision, makeDefault, ...input }] = await Promise.all([
    params,
    readJson(request, updateSchema),
  ])
  const data =
    makeDefault === undefined
      ? await updateProfile(user.id, id, revision, input)
      : (
          await saveProfileAndDefault(user.id, {
            id,
            revision,
            input,
            makeDefault,
          })
        ).profile
  return Response.json({ data })
})

export const DELETE = api(async (request, { params }: Context) => {
  const { user } = await requireSession(request, 'uploadProfiles.manage')
  const { id } = await params
  await deleteProfile(user.id, id)
  return Response.json({ data: { deleted: true } })
})
