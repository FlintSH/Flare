import { requireSession } from '@/lib/http/access'
import { readJson } from '@/lib/http/request'
import { routes } from '@/lib/http/route'
import { runMaintenanceAction } from '@/lib/maintenance/actions'
import { maintenanceActionSchema } from '@/lib/maintenance/schema'
import { ADMIN_PERMISSIONS } from '@/lib/permissions/admin-actions'

const api = routes('/api/settings/maintenance/actions', {
  failure: { message: 'Maintenance action failed' },
})

/** Executes a single validated, audited maintenance repair or cleanup action. */
export const POST = api(async (request) => {
  await requireSession(request, ADMIN_PERMISSIONS.runMaintenance, {
    refuseApiCredentials: true,
    fresh: true,
  })
  return runMaintenanceAction(await readJson(request, maintenanceActionSchema))
})
