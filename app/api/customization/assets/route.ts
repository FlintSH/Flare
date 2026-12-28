import { readImageUpload } from '@/lib/customization/image-upload'
import { LOGO_POLICY } from '@/lib/customization/logo'
import { dataJson, sessionRoutes } from '@/lib/utils/route-helpers'

const api = sessionRoutes('/api/customization/assets', {
  permission: 'appearance.manage',
  respond: dataJson,
  failure: { message: 'This image could not be read.' },
})

export const POST = api(async ({ request }) => {
  const { bytes, type } = await readImageUpload(request, LOGO_POLICY)
  return { url: `data:${type};base64,${bytes.toString('base64')}` }
})
