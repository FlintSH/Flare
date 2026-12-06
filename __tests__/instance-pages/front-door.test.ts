import type { ReactElement } from 'react'

import Home from '@/app/(main)/page'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { Welcome } from '@/components/auth/welcome'
import { InstancePageView } from '@/components/instance-pages/page-view'

import { DEFAULT_CONFIG, type FlareConfig, configSchema } from '@/lib/config'
import { linkify, paragraphs, publishedPages } from '@/lib/instance-pages'
import { settingsPatchAllowed } from '@/lib/permissions/settings'

const state = vi.hoisted(() => ({
  config: null as unknown as FlareConfig,
  session: null as null | { user: { id: string } },
}))
vi.mock('@/lib/config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/config')>()),
  getConfig: async () => state.config,
}))
vi.mock('@/lib/setup/status', () => ({ isSetupComplete: async () => true }))
vi.mock('@/lib/auth/page-session', () => ({
  getRequestSession: async () => state.session,
}))
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`redirect ${url}`)
  },
  notFound: () => {
    throw new Error('not found')
  },
}))

function withGeneral(change: Partial<FlareConfig['settings']['general']>) {
  const config = structuredClone(DEFAULT_CONFIG)
  Object.assign(config.settings.general, change)
  return config
}
const home = (preview?: string) =>
  Home({ searchParams: Promise.resolve({ preview }) }) as Promise<
    ReactElement<Record<string, unknown>>
  >

beforeEach(() => {
  state.config = structuredClone(DEFAULT_CONFIG)
  state.session = null
})

describe('the front door', () => {
  it('starts as the sign-in page with no instance pages, so upgrading changes nothing', () => {
    expect(DEFAULT_CONFIG.settings.general.frontDoor).toBe('signIn')
    expect(DEFAULT_CONFIG.settings.general.pages).toEqual({
      terms: '',
      privacy: '',
      contact: '',
    })
    // Settings saved before these existed read the same way.
    const saved = structuredClone(DEFAULT_CONFIG) as unknown as {
      settings: { general: Record<string, unknown> }
    }
    delete saved.settings.general.frontDoor
    delete saved.settings.general.pages
    const read = configSchema.parse(saved).settings.general
    expect(read.frontDoor).toBe('signIn')
    expect(read.pages.contact).toBe('')
  })

  it('sends signed-out visitors to sign in unless the instance chose a welcome page', async () => {
    await expect(home()).rejects.toThrow('redirect /auth/login')
    state.config = withGeneral({
      frontDoor: 'welcome',
      registrations: { ...DEFAULT_CONFIG.settings.general.registrations },
    })
    const page = await home()
    expect(page.type).toBe(Welcome)
    expect(page.props).toEqual({
      registrationsEnabled: true,
      disabledMessage: '',
    })
  })

  it('passes closed registration and its message to the welcome page', async () => {
    state.config = withGeneral({
      frontDoor: 'welcome',
      registrations: {
        ...DEFAULT_CONFIG.settings.general.registrations,
        enabled: false,
        disabledMessage: 'Ask Sam for an invite.',
      },
    })
    expect((await home()).props).toEqual({
      registrationsEnabled: false,
      disabledMessage: 'Ask Sam for an invite.',
    })
  })

  it('sends signed-in people to the dashboard, unless they asked to preview it', async () => {
    state.session = { user: { id: 'admin' } }
    state.config = withGeneral({ frontDoor: 'welcome' })
    await expect(home()).rejects.toThrow('redirect /dashboard')
    // Settings links to the preview, before or after choosing it.
    state.config = withGeneral({ frontDoor: 'signIn' })
    expect((await home('welcome')).type).toBe(Welcome)
  })

  it('is changed with settings.general, like the other General cards', () => {
    const general = { permissions: ['settings.general'] }
    const security = { permissions: ['settings.security'] }
    for (const patch of [
      { general: { frontDoor: 'welcome' } },
      { general: { pages: { terms: 'Be kind.' } } },
    ]) {
      expect(settingsPatchAllowed(general, patch)).toBe(true)
      expect(settingsPatchAllowed(security, patch)).toBe(false)
    }
  })
})

describe('an instance page', () => {
  it('is missing while it has no text', async () => {
    await expect(InstancePageView({ page: 'terms' })).rejects.toThrow(
      'not found'
    )
    state.config = withGeneral({
      pages: { terms: 'Be kind.', privacy: '', contact: '' },
    })
    await expect(InstancePageView({ page: 'terms' })).resolves.toBeTruthy()
    await expect(InstancePageView({ page: 'privacy' })).rejects.toThrow(
      'not found'
    )
  })

  it('is linked only once it has text', () => {
    expect(
      publishedPages({ terms: 'Be kind.', privacy: ' ', contact: '' })
    ).toEqual({ terms: true, privacy: false, contact: false })
  })

  it('refuses text longer than 20,000 characters', () => {
    const config = withGeneral({
      pages: { terms: 'x'.repeat(20_001), privacy: '', contact: '' },
    })
    expect(() => configSchema.parse(config)).toThrow()
  })
})

describe('plain text on an instance page', () => {
  it('starts a paragraph at a blank line and keeps single line breaks', () => {
    expect(
      paragraphs('First line\r\nsecond line\n\n\n  \nNext paragraph\n')
    ).toEqual([['First line', 'second line'], ['Next paragraph']])
  })

  it('turns web and email addresses into links, leaving sentence punctuation out', () => {
    expect(
      linkify('Write to abuse@example.test or see https://example.test/rules.')
    ).toEqual([
      { kind: 'text', text: 'Write to ' },
      {
        kind: 'link',
        text: 'abuse@example.test',
        href: 'mailto:abuse@example.test',
      },
      { kind: 'text', text: ' or see ' },
      {
        kind: 'link',
        text: 'https://example.test/rules',
        href: 'https://example.test/rules',
      },
      { kind: 'text', text: '.' },
    ])
  })

  it('keeps a parenthesis that belongs to the address, and drops one that closes the sentence', () => {
    const links = (line: string) =>
      linkify(line)
        .filter((part) => part.kind === 'link')
        .map((part) => part.text)
    expect(
      links('About us: https://en.wikipedia.org/wiki/Flare_(software).')
    ).toEqual(['https://en.wikipedia.org/wiki/Flare_(software)'])
    expect(
      links(
        '(Rules at https://example.test/rules_(v2)) and (https://example.test/faq)'
      )
    ).toEqual(['https://example.test/rules_(v2)', 'https://example.test/faq'])
    expect(
      linkify('See https://example.test/a), then stop.').map(
        (part) => part.text
      )
    ).toEqual(['See ', 'https://example.test/a', '), then stop.'])
    expect(links('Just https:// alone')).toEqual([])
  })

  it('links nothing else, so no markup or script address gets through', () => {
    for (const line of [
      '<a href="https://example.test">x</a>',
      'javascript:alert(1)',
      '[label](https://example.test)',
    ])
      for (const part of linkify(line))
        if (part.kind === 'link')
          expect(part.href).toMatch(/^(https?:\/\/|mailto:)/)
    expect(linkify('javascript:alert(1)')).toEqual([
      { kind: 'text', text: 'javascript:alert(1)' },
    ])
  })
})
