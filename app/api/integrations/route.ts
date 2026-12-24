import { requireSession } from '@/lib/http/access'
import { readJson } from '@/lib/http/request'
import { routes } from '@/lib/http/route'
import {
  listIntegrations,
  runIntegrationCommand,
} from '@/lib/integrations/service'

const api = routes('/api/integrations', {
  failure: { message: 'Internal server error' },
})

// The panel reloads this every five seconds while it is open.
export const GET = api(
  async (request) => {
    const { user } = await requireSession(request, [
      'tokens.manage',
      'webhooks.manage',
    ])
    return listIntegrations(user)
  },
  { audit: { skipSuccess: true } }
)

export const POST = api(
  async (request) => {
    const { user } = await requireSession(request)
    const body = await readJson(request, { limit: 16_384 })
    return runIntegrationCommand(user, body)
  },
  {
    failure: {
      message:
        'Could not update integrations. Check the server database and encryption configuration.',
    },
  }
)
