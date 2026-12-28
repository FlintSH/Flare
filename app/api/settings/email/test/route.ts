import { z } from 'zod'

import { testEmailSettings, testSavedEmailSettings } from '@/lib/email/admin'
import { prepareEmailConfig } from '@/lib/email/config'
import { emailConfigSchema } from '@/lib/email/schema'
import { parseInput } from '@/lib/http/request'

import { emailAdminRoutes } from '../_helpers'

const testSchema = z.object({
  action: z.enum(['connection', 'send']),
  recipient: z.string().email().optional(),
  config: z.unknown().optional(),
  clearPassword: z.boolean().optional(),
})

const api = emailAdminRoutes('/api/settings/email/test')

export const POST = api(
  async ({ body }) => ({
    // The form can test what it shows before saving it.
    message: body.config
      ? await testEmailSettings(
          (
            await prepareEmailConfig(
              parseInput(emailConfigSchema, body.config),
              body.clearPassword
            )
          ).candidate,
          body
        )
      : await testSavedEmailSettings(body),
  }),
  { schema: testSchema }
)
