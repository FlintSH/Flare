import { uploadProfileRoutes } from '@/lib/uploads/http'
import { profileRecipe } from '@/lib/uploads/profiles'
import { sessionRoutes } from '@/lib/utils/route-helpers'

const api = sessionRoutes<{ id: string }>('/api/upload-profiles/[id]/export', {
  ...uploadProfileRoutes,
  permission: 'uploadProfiles.manage',
})

export const GET = api(
  async ({ user, params: { id } }) =>
    new Response(JSON.stringify(await profileRecipe(user.id, id), null, 2), {
      headers: {
        'Content-Type': 'application/json',
        'Content-Disposition':
          'attachment; filename="flare-upload-profile.json"',
        'Cache-Control': 'no-store',
      },
    })
)
