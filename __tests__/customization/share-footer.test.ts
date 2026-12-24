import React from 'react'

import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

import { AppearancePreview } from '@/components/customization/appearance-preview'
import { CustomizationStudio } from '@/components/customization/customization-studio'

import {
  type AppearanceDocument,
  DEFAULT_APPEARANCE,
  DEFAULT_CUSTOMIZATION,
} from '@/lib/customization/schema'
import { showsShareFooter } from '@/lib/customization/sharing'

const session = vi.hoisted(() => ({ permissions: [] as string[] }))
vi.mock('@/lib/auth/client', () => ({
  useSession: () => ({
    data: { user: { id: 'designer', permissions: session.permissions } },
    status: 'authenticated',
  }),
}))
vi.mock('@/lib/router/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn() }),
  useLinkStatus: () => ({ pending: false }),
}))

const footer = (showFooter: boolean | null): AppearanceDocument => ({
  ...DEFAULT_APPEARANCE,
  sharing: { ...DEFAULT_APPEARANCE.sharing, showFooter },
})

const preview = (document: AppearanceDocument, creditsFooter = true) =>
  renderToStaticMarkup(
    React.createElement(AppearancePreview, {
      document,
      creditsFooter,
      mode: 'dark',
      onModeChange: () => {},
      protectedPreview: false,
      onProtectedChange: () => {},
    })
  )

describe('share-page footer', () => {
  it.each([
    [null, true, true],
    [null, false, false],
    [true, false, true],
    [false, true, false],
  ])(
    'with the appearance choosing %s and credits %s, shows it: %s',
    (choice, credits, shown) => {
      expect(showsShareFooter(footer(choice), credits)).toBe(shown)
    }
  )

  it('previews an inherited footer only when the instance shows credits', () => {
    const text = DEFAULT_APPEARANCE.brand.footerText
    expect(preview(footer(null), true)).toContain(text)
    expect(preview(footer(null), false)).not.toContain(text)
  })

  // Every switch in the studio's sharing details changes its preview.
  it('previews the expiry notice only while Show expiration is on', () => {
    const expiry = (showExpiry: boolean): AppearanceDocument => ({
      ...DEFAULT_APPEARANCE,
      sharing: { ...DEFAULT_APPEARANCE.sharing, showExpiry },
    })
    expect(preview(expiry(true))).toContain('Expires in 3 days')
    expect(preview(expiry(false))).not.toContain('Expires in')
  })
})

describe('appearance studio links', () => {
  const studio = (permissions: string[]) => {
    session.permissions = permissions
    return renderToStaticMarkup(
      React.createElement(CustomizationStudio, {
        initialState: DEFAULT_CUSTOMIZATION,
        creditsFooter: true,
        recovery: true,
      })
    )
  }

  it('links Custom CSS and HTML for administrators, who see the editors', () => {
    const html = studio(['administrator'])
    expect(html).toContain('href="#advanced-styles"')
    expect(html).toContain('recovery=1#advanced-styles')
  })

  it('gives delegated designers no link to editors they cannot see', () => {
    const html = studio(['settings.read', 'appearance.manage'])
    expect(html).not.toContain('advanced-styles')
  })
})
