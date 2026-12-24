import { routes } from '@/lib/http/route'
import { uploaderClientResponse } from '@/lib/uploads/uploader-clients/server'

const api = routes('/api/profile/bash', {
  failure: { message: 'Failed to generate bash script' },
})

export const GET = api((request) => uploaderClientResponse('bash', request))
