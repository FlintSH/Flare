import { requireSession } from '@/lib/http/access'
import { readJson } from '@/lib/http/request'
import { routes } from '@/lib/http/route'
import {
  listIntegrations,
  runIntegrationCommand,
} from '@/lib/integrations/service'
import { rateLimit, requestLimit } from '@/lib/security/rate-limit'

const api = routes('/api/integrations')
const integrationsWriteLimiter = requestLimit('integrations-write', 240, 60)

// The panel reloads this every five seconds while it is open.
export const GET = api(
  async (request) => {
    const { user } = await requireSession(
      request,
      ['tokens.manage', 'webhooks.manage'],
      { refuseApiCredentials: true }
    )
    return listIntegrations(user)
  },
  { audit: { skipSuccess: true } }
)

export const POST = api(
  async (request) => {
    await rateLimit(request, integrationsWriteLimiter)
    const { user } = await requireSession(request, undefined, {
      refuseApiCredentials: true,
    })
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
