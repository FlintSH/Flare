import { FAVICON_POLICY } from '@/lib/customization/favicon'
import { removeFavicon, saveFavicon } from '@/lib/customization/favicon/server'
import { readImageUpload } from '@/lib/customization/image-upload'
import { sessionRoutes } from '@/lib/utils/route-helpers'

const api = sessionRoutes('/api/settings/favicon', {
  permission: 'appearance.manage',
})

export const POST = api(async ({ request }) => {
  const { bytes } = await readImageUpload(request, FAVICON_POLICY)
  return { url: await saveFavicon(bytes) }
})

export const DELETE = api(async () => {
  await removeFavicon()
  return { url: null }
})
