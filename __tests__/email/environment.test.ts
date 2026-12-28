import { globSync, readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

import { emailOverrides } from '@/lib/email/environment'
import { DEFAULT_EMAIL_CONFIG } from '@/lib/email/schema'

it('names every email variable somewhere in the handbook', () => {
  const handbook = globSync('docs/site/{admin,api,guide,hosting}/*.md')
    .map((page) => readFileSync(page, 'utf8'))
    .join('\n')
  const names = emailOverrides(DEFAULT_EMAIL_CONFIG).map(({ name }) => name)
  expect(names).toContain('FLARE_EMAIL_SMTP_HOST')
  expect(names.filter((name) => !handbook.includes(name))).toEqual([])
})
