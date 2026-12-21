import {
  resetAssetManifestCache,
  setAssetManifestForTest,
} from '@/server/html/manifest'
import { renderSpaShell } from '@/server/html/shell'
import { serveStaticAsset } from '@/server/static'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { DEFAULT_CONFIG } from '@/lib/config'

const stylesheet = readFileSync('app/globals.css', 'utf8')

/** The `@font-face` rules of a family, as written. */
function fontFaces(family: string) {
  return [...stylesheet.matchAll(/@font-face \{([^}]*)\}/g)]
    .map((match) => match[1])
    .filter((rule) => rule.includes(`font-family: '${family}';`))
}

afterEach(() => {
  resetAssetManifestCache()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

describe('Inter on Flare’s pages', () => {
  it('loads both files through the build, which names them by their content', () => {
    const sources = fontFaces('Inter').map(
      (rule) => /src: url\('([^']+)'\)/.exec(rule)?.[1]
    )
    // A relative address is one Vite copies to `/assets/` under a hashed
    // name; one starting with `/` it would leave as it is.
    expect(sources).toEqual([
      './fonts/Inter-latin.woff2',
      './fonts/Inter-other.woff2',
    ])
    for (const source of sources) {
      expect(existsSync(`app/${source!.slice(2)}`), source).toBe(true)
    }
  })

  it('draws text in Arial sized like Inter until Inter arrives, as next/font did', () => {
    const [fallback] = fontFaces('Inter Fallback')
    expect(fallback).toBeDefined()
    expect(fallback).toContain("src: local('Arial');")
    expect(fallback).toContain('ascent-override: 89.79%;')
    expect(fallback).toContain('descent-override: 22.36%;')
    expect(fallback).toContain('line-gap-override: 0%;')
    expect(fallback).toContain('size-adjust: 107.89%;')
    expect(stylesheet).toMatch(
      /:root \{[^}]*--font-inter: 'Inter', 'Inter Fallback', ui-sans-serif, system-ui, sans-serif;/
    )
  })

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

  it('still answers the WOFF2 addresses of 3.1 and 3.2, with the build’s copy', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'flare-fonts-'))
    try {
      mkdirSync(path.join(root, 'dist/client/.vite'), { recursive: true })
      mkdirSync(path.join(root, 'dist/client/assets'))
      writeFileSync(
        path.join(root, 'dist/client/assets/Inter-other-C0ffee12.woff2'),
        'built copy'
      )
      writeFileSync(
        path.join(root, 'dist/client/.vite/manifest.json'),
        JSON.stringify({
          'app/fonts/Inter-other.woff2': {
            file: 'assets/Inter-other-C0ffee12.woff2',
            src: 'app/fonts/Inter-other.woff2',
          },
        })
      )
      // The server finds the build from the directory it starts in.
      vi.spyOn(process, 'cwd').mockReturnValue(root)
      vi.resetModules()
      const { serveStaticAsset: serveFromBuild } =
        await import('@/server/static')
      const pathname = '/fonts/inter/Inter-other.woff2'
      const response = await serveFromBuild(
        new Request(`http://localhost${pathname}`),
        pathname
      )
      expect(response?.status).toBe(200)
      expect(response?.headers.get('content-type')).toBe('font/woff2')
      expect(response?.headers.get('cache-control')).toBe(
        'public, max-age=86400'
      )
      expect(await response?.text()).toBe('built copy')
    } finally {
      vi.restoreAllMocks()
      vi.resetModules()
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('answers them from the source files in dev', async () => {
    vi.stubEnv('NODE_ENV', 'development')
    const pathname = '/fonts/inter/Inter-latin.woff2'
    const response = await serveStaticAsset(
      new Request(`http://localhost${pathname}`),
      pathname
    )
    expect(response?.status).toBe(200)
    const body = Buffer.from(await response!.arrayBuffer())
    expect(body.equals(readFileSync('app/fonts/Inter-latin.woff2'))).toBe(true)
  })
})
