import { routes } from '@/lib/http/route'
import { uploaderClientResponse } from '@/lib/uploads/uploader-clients/server'

const api = routes('/api/profile/flameshot', {
  failure: { message: 'Failed to generate Flameshot script' },
})

export const POST = api((request) =>
  uploaderClientResponse('flameshot', request)
)
