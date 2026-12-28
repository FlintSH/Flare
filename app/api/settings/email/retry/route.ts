import { z } from 'zod'

import { retryMail } from '@/lib/email/outbox'
import { HttpError } from '@/lib/http/errors'

import { emailAdminRoutes } from '../_helpers'

const api = emailAdminRoutes('/api/settings/email/retry')

export const POST = api(
  async ({ body: { id } }) => {
    if (!(await retryMail(id)))
      throw new HttpError(
        400,
        'This message cannot be retried. Its account link may have expired or been replaced.'
      )
    return { message: 'Message queued for retry' }
  },
  { schema: z.object({ id: z.string().min(1).max(100) }) }
)
