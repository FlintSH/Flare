import { routes } from '@/lib/http/route'
import { uploaderClientResponse } from '@/lib/uploads/uploader-clients/server'

const api = routes('/api/profile/sharex', {
  failure: { message: 'Internal server error' },
})

export const GET = api((request) => uploaderClientResponse('sharex', request))
