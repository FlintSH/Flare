import { describe, expect, it } from 'vitest'

import {
  PROFILE_ANCHOR_ALIASES,
  PROFILE_SECTIONS,
  PROFILE_SECTION_ALIASES,
  SETTINGS_SECTIONS,
  SETTINGS_SECTION_ALIASES,
  readPreferenceSection,
  resolvePreferenceUrl,
} from '@/lib/preferences/navigation'

describe('preference link normalization', () => {
  it('opens Account for a saved link to the profile appearance section', () => {
    const input = new URL(
      'https://flare.example/dashboard/profile?section=appearance&source=bookmark'
    )
    const result = resolvePreferenceUrl(
      input,
      PROFILE_SECTIONS,
      'account',
      PROFILE_SECTION_ALIASES,
      PROFILE_ANCHOR_ALIASES
    )
    // The theme is in the account menu, so no card is named.
    expect(result.section).toBe('account')
    expect(result.url.pathname + result.url.search + result.url.hash).toBe(
      '/dashboard/profile?section=account&source=bookmark'
    )
    expect(input.searchParams.get('section')).toBe('appearance')
    expect(
      readPreferenceSection(
        'appearance',
        PROFILE_SECTIONS,
        'account',
        PROFILE_SECTION_ALIASES
      )
    ).toBe('account')
  })

  it('lists the profile sections in the order the page shows them', () => {
    expect(PROFILE_SECTIONS).toEqual([
      'account',
      'security',
      'uploads',
      'integrations',
      'embeds',
      'invites',
      'data',
    ])
    // Security is a section of its own now, not a name for a card.
    expect(
      readPreferenceSection(
        'security',
        PROFILE_SECTIONS,
        'account',
        PROFILE_SECTION_ALIASES
      )
    ).toBe('security')
  })

  it.each([
    ['?section=account#password', '?section=security#password'],
    ['?section=account#sign-in-security', '?section=security#sign-in-security'],
    ['?section=account#active-sessions', '?section=security#active-sessions'],
    ['?section=account#login-history', '?section=security#login-history'],
    // Without a section the page opens Account, where these cards were.
    ['#password', '?section=security#password'],
    ['?section=account#workspace-appearance', '?section=account'],
    ['?section=appearance#workspace-appearance', '?section=account'],
    ['?section=uploads#upload-tools', '?section=integrations#connections'],
    ['?section=uploads#upload-defaults', '?section=uploads#upload-profiles'],
    ['?section=integrations#api-tokens', '?section=integrations#connections'],
    ['?section=integrations#agents', '?section=integrations#connections'],
  ])('follows a card that moved: %s', (before, after) => {
    const { section, url } = resolvePreferenceUrl(
      new URL(`https://flare.example/dashboard/profile${before}`),
      PROFILE_SECTIONS,
      'account',
      PROFILE_SECTION_ALIASES,
      PROFILE_ANCHOR_ALIASES
    )
    expect(url.search + url.hash).toBe(after)
    expect(section).toBe(url.searchParams.get('section'))
    // The new address is where it stays.
    expect(
      resolvePreferenceUrl(
        url,
        PROFILE_SECTIONS,
        'account',
        PROFILE_SECTION_ALIASES,
        PROFILE_ANCHOR_ALIASES
      ).url.href
    ).toBe(url.href)
  })

  it.each([
    '?section=security#password',
    '?section=account#profile-identity',
    '?section=account#vanity-url',
    '?section=uploads#upload-profiles',
    '?section=integrations#webhooks',
    '?section=data#password',
    '?section=account&source=help#password-reset',
  ])('leaves a card that did not move alone: %s', (address) => {
    const input = new URL(`https://flare.example/dashboard/profile${address}`)
    const { section, url } = resolvePreferenceUrl(
      input,
      PROFILE_SECTIONS,
      'account',
      PROFILE_SECTION_ALIASES,
      PROFILE_ANCHOR_ALIASES
    )
    expect(url.href).toBe(input.href)
    expect(section).toBe(input.searchParams.get('section'))
  })

  it('keeps other query values when a card moves', () => {
    const { url } = resolvePreferenceUrl(
      new URL(
        'https://flare.example/dashboard/profile?source=help&section=account#active-sessions'
      ),
      PROFILE_SECTIONS,
      'account',
      PROFILE_SECTION_ALIASES,
      PROFILE_ANCHOR_ALIASES
    )
    expect(url.search + url.hash).toBe(
      '?source=help&section=security#active-sessions'
    )
  })

  it('does not follow a moved card from a repeated section parameter', () => {
    const input = new URL(
      'https://flare.example/dashboard/profile?section=account&section=data#password'
    )
    expect(
      resolvePreferenceUrl(
        input,
        PROFILE_SECTIONS,
        'account',
        PROFILE_SECTION_ALIASES,
        PROFILE_ANCHOR_ALIASES
      )
    ).toEqual({ section: 'account', url: input })
  })

  it('only follows moved cards when it is given them', () => {
    const input = new URL(
      'https://flare.example/dashboard/profile?section=account#password'
    )
    expect(
      resolvePreferenceUrl(
        input,
        PROFILE_SECTIONS,
        'account',
        PROFILE_SECTION_ALIASES
      )
    ).toEqual({ section: 'account', url: input })
  })

  it.each([
    ['advanced', 'appearance', 'advanced-styles'],
    ['about', 'general', 'instance-information'],
  ])('preserves recovery when resolving %s', (legacy, section, anchor) => {
    const { url, section: selected } = resolvePreferenceUrl(
      new URL(
        `https://flare.example/dashboard/settings?section=${legacy}&recovery=1&source=help`
      ),
      SETTINGS_SECTIONS,
      'general',
      SETTINGS_SECTION_ALIASES
    )
    expect(selected).toBe(section)
    expect(url.searchParams.get('recovery')).toBe('1')
    expect(url.searchParams.get('source')).toBe('help')
    expect(url.searchParams.get('section')).toBe(section)
    expect(url.hash).toBe(`#${anchor}`)
    expect(
      resolvePreferenceUrl(
        url,
        SETTINGS_SECTIONS,
        'general',
        SETTINGS_SECTION_ALIASES
      ).url.href
    ).toBe(url.href)
  })

  it('retains an explicitly requested card anchor', () => {
    const { url } = resolvePreferenceUrl(
      new URL(
        'https://flare.example/dashboard/settings?section=advanced&recovery=1#custom-css'
      ),
      SETTINGS_SECTIONS,
      'general',
      SETTINGS_SECTION_ALIASES
    )
    expect(url.hash).toBe('#custom-css')
    expect(url.searchParams.get('section')).toBe('appearance')
  })

  it.each([
    undefined,
    null,
    '',
    'constructor',
    '__proto__',
    'https://untrusted.example',
    'advanced&recovery=1',
    ['advanced', 'appearance'],
  ])('rejects invalid section values: %j', (value) => {
    expect(
      readPreferenceSection(
        value,
        SETTINGS_SECTIONS,
        'general',
        SETTINGS_SECTION_ALIASES
      )
    ).toBe('general')
  })

  it('matches server fallback for repeated section parameters', () => {
    const { section, url } = resolvePreferenceUrl(
      new URL(
        'https://flare.example/dashboard/settings?section=advanced&section=email&recovery=1'
      ),
      SETTINGS_SECTIONS,
      'general',
      SETTINGS_SECTION_ALIASES
    )
    expect(section).toBe('general')
    expect(url.hash).toBe('')
    expect(url.searchParams.getAll('section')).toEqual(['advanced', 'email'])
  })

  it('keeps canonical links and fragments unchanged', () => {
    const input = new URL(
      'https://flare.example/dashboard/profile?section=security#active-sessions'
    )
    expect(
      resolvePreferenceUrl(
        input,
        PROFILE_SECTIONS,
        'account',
        PROFILE_SECTION_ALIASES,
        PROFILE_ANCHOR_ALIASES
      )
    ).toEqual({ section: 'security', url: input })
  })

  it('never names a section or card that does not exist', () => {
    for (const target of [
      ...Object.values(PROFILE_SECTION_ALIASES),
      ...Object.values(PROFILE_ANCHOR_ALIASES),
    ])
      expect(PROFILE_SECTIONS).toContain(target.section)
    // A moved card is named by a real section, and never by itself.
    for (const [from, to] of Object.entries(PROFILE_ANCHOR_ALIASES)) {
      const [section, anchor] = from.split('#')
      expect(PROFILE_SECTIONS).toContain(section)
      expect(anchor).toBeTruthy()
      expect(`${to.section}#${'anchor' in to ? to.anchor : ''}`).not.toBe(from)
      expect(
        Object.hasOwn(
          PROFILE_ANCHOR_ALIASES,
          `${to.section}#${'anchor' in to ? to.anchor : ''}`
        )
      ).toBe(false)
    }
  })
})
