import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

import { emailOverrides } from '@/lib/email/environment'
import { DEFAULT_EMAIL_CONFIG } from '@/lib/email/schema'

it('documents every email variable in the configuration reference', () => {
  const reference = readFileSync('docs/site/hosting/configuration.md', 'utf8')
  const names = emailOverrides(DEFAULT_EMAIL_CONFIG).map(({ name }) => name)
  expect(names).toContain('FLARE_EMAIL_SMTP_HOST')
  expect(names.filter((name) => !reference.includes(name))).toEqual([])
})
