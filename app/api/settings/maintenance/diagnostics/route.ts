import { buildRedactedDiagnostics } from '@/lib/maintenance/diagnostics'

import { maintenanceRoutes } from '../_helpers'

const api = maintenanceRoutes(
  '/api/settings/maintenance/diagnostics',
  'read',
  'Could not generate diagnostics report'
)

/** Returns a strictly allowlisted, redacted JSON diagnostic bundle. */
export const GET = api(async ({ request }) => {
  const report = await buildRedactedDiagnostics()
  if (new URL(request.url).searchParams.get('download') === '1') {
    const date = new Date().toISOString().slice(0, 10)
    return new Response(JSON.stringify(report, null, 2), {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename="flare-diagnostics-${date}.json"`,
        'Cache-Control': 'private, no-store',
      },
    })
  }
  return report
})
