import { routes } from '@/lib/http/route'
import { uploaderClientResponse } from '@/lib/uploads/uploader-clients/server'

const api = routes('/api/profile/itake')

export const GET = api((request) => uploaderClientResponse('itake', request))
