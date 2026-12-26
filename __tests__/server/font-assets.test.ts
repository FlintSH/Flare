import { setAssetManifestForTest } from '@/server/html/manifest'
import { renderSpaShell } from '@/server/html/shell'
import { serveStaticAsset } from '@/server/static'
import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'

import { DEFAULT_CONFIG } from '@/lib/config'

const stylesheet = readFileSync('app/globals.css', 'utf8')

afterEach(() => {
  setAssetManifestForTest()
})

describe('Inter on Flare’s pages', () => {
  it('keeps the variables custom CSS written for 3.1 and 3.2 may name', () => {
    expect(stylesheet).toMatch(
      /:root \{[^}]*--font-inter-latin: 'Inter', 'Inter Fallback';/
    )
    expect(stylesheet).toMatch(/:root \{[^}]*--font-inter-other: 'Inter';/)
  })

  it('preloads the hashed copy the stylesheet loads', async () => {
    setAssetManifestForTest({
      'app/fonts/Inter-latin.woff2': {
        file: 'assets/Inter-latin-C0ffee12.woff2',
        src: 'app/fonts/Inter-latin.woff2',
      },
    })
    const html = await (
      await renderSpaShell({ config: DEFAULT_CONFIG, bootstrap: {} })
    ).text()
    expect(html).toContain(
      '<link rel="preload" as="font" type="font/woff2" crossorigin href="/assets/Inter-latin-C0ffee12.woff2">'
    )
    expect(html).not.toContain('/fonts/inter/Inter-latin.woff2')
  })

  it('preloads nothing it can’t name, rather than a file that isn’t there', async () => {
    setAssetManifestForTest({})
    const html = await (
      await renderSpaShell({ config: DEFAULT_CONFIG, bootstrap: {} })
    ).text()
    expect(html).not.toContain('rel="preload" as="font"')
  })

  it('lets browsers check the TTFs at /fonts/ again, since their names never change', async () => {
    const pathname = '/fonts/inter/Inter-VariableFont_opsz_wght.ttf'
    const response = await serveStaticAsset(
      new Request(`http://localhost${pathname}`),
      pathname
    )
    expect(response?.status).toBe(200)
    expect(response?.headers.get('cache-control')).toBe('public, max-age=86400')
    await response?.body?.cancel()
  })

  it('shows the arrows and key symbols of buttons from the Latin file', () => {
    const [, ranges] = /Inter-latin[^}]*unicode-range:([^;]+);/.exec(
      stylesheet
    )!
    const inLatin = (character: string) =>
      ranges.split(',').some((range) => {
        const [first, last = first] = range.trim().slice(2).split('-')
        const point = character.codePointAt(0)!
        return point >= parseInt(first, 16) && point <= parseInt(last, 16)
      })
    expect([...'←→↵⌘'].filter((character) => !inLatin(character))).toEqual([])
  })
})
