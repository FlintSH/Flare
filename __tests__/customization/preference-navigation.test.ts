import { describe, expect, it } from 'vitest'

import {
  SETTINGS_SECTIONS,
  readPreferenceSection,
} from '@/lib/preferences/navigation'

describe('the section an address names', () => {
  it('opens a section that exists', () => {
    expect(readPreferenceSection('email', SETTINGS_SECTIONS, 'general')).toBe(
      'email'
    )
  })

  it.each([
    undefined,
    null,
    '',
    'constructor',
    '__proto__',
    'https://untrusted.example',
    'email&recovery=1',
    ['email', 'appearance'],
  ])('opens the default section for %j', (value) => {
    expect(readPreferenceSection(value, SETTINGS_SECTIONS, 'general')).toBe(
      'general'
    )
  })
})
