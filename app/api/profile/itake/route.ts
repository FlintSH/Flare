import { routes } from '@/lib/http/route'
import { uploaderClientResponse } from '@/lib/uploads/uploader-clients/server'

const api = routes('/api/profile/itake', {
  failure: { message: 'Internal server error' },
})

export const GET = api((request) => uploaderClientResponse('itake', request))
