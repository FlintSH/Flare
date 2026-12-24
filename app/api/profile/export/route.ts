import { withFileAdmission } from '@/lib/files/stream-guard'
import { requireAccount } from '@/lib/http/access'
import { routes } from '@/lib/http/route'
import { loggers } from '@/lib/logger'
import { exportAccountData, exportFilename } from '@/lib/users/export'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

const api = routes('/api/profile/export', {
  failure: { message: 'Internal server error' },
  logger: loggers.users,
})

const exportHeaders = (filename: string) => ({
  'Content-Type': 'application/zip',
  'Content-Disposition': `attachment; filename="${filename}"`,
  'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
})

export const GET = api((request) =>
  withFileAdmission(request, async () => {
    const { id: userId } = await requireAccount(request)
    if (request.method === 'HEAD')
      return new Response(null, {
        headers: exportHeaders(exportFilename(new Date())),
      })
    const { filename, body } = await exportAccountData(userId, {
      signal: request.signal,
    })
    return new Response(body, {
      headers: exportHeaders(filename),
    })
  })
)
