import { runMaintenanceAction } from '@/lib/maintenance/actions'
import { maintenanceActionSchema } from '@/lib/maintenance/schema'

import { maintenanceRoutes } from '../_helpers'

const api = maintenanceRoutes('/actions', 'run', 'Maintenance action failed')

/** Executes a single validated, audited maintenance repair or cleanup action. */
export const POST = api(({ body }) => runMaintenanceAction(body), {
  schema: maintenanceActionSchema,
})
