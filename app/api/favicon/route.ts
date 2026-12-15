import { faviconResponse } from '@/lib/customization/favicon/server'
import { withFileAdmission } from '@/lib/files/stream-guard'
import { keepContentLength } from '@/lib/http/content-length'
import { loggers } from '@/lib/logger'

export async function GET(request: Request) {
  return withFileAdmission(request, async () => {
    try {
      return keepContentLength(await faviconResponse(request))
    } catch (error) {
      loggers.files.error('Favicon serve error:', error as Error)
      return new Response(null, { status: 500 })
    }
  })
}
