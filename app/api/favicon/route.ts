import { faviconResponse } from '@/lib/customization/favicon/server'
import { withFileAdmission } from '@/lib/files/stream-guard'
import { loggers } from '@/lib/logger'

export async function GET(request: Request) {
  return withFileAdmission(request, async () => {
    try {
      return await faviconResponse(request)
    } catch (error) {
      if (request.signal.aborted) return new Response(null, { status: 204 })
      loggers.files.error('Favicon serve error:', error)
      return new Response(null, { status: 500 })
    }
  })
}
