import { NextResponse } from 'next/server'

import { requireSession } from '@/lib/http/access'
import { routes } from '@/lib/http/route'
import { buildRedactedDiagnostics } from '@/lib/maintenance/diagnostics'
import { ADMIN_PERMISSIONS } from '@/lib/permissions/admin-actions'

const api = routes('/api/settings/maintenance/diagnostics', {
  headers: { 'Cache-Control': 'private, no-store' },
  failure: { message: 'Could not generate diagnostics report' },
})

/** Returns a strictly allowlisted, redacted JSON diagnostic bundle. */
export const GET = api(async (request) => {
  await requireSession(request, ADMIN_PERMISSIONS.readMaintenance, {
    refuseApiCredentials: true,
  })
  const report = await buildRedactedDiagnostics()
  const url = new URL(request.url)
  if (url.searchParams.get('download') === '1') {
    const date = new Date().toISOString().slice(0, 10)
    return new NextResponse(JSON.stringify(report, null, 2), {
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
