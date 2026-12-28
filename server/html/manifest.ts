import { readFileSync } from 'node:fs'
import path from 'node:path'

interface ViteManifestEntry {
  file: string
  name?: string
  src?: string
  isEntry?: boolean
  css?: string[]
  imports?: string[]
}

type ViteManifest = Record<string, ViteManifestEntry>

interface EntryAssets {
  scripts: string[]
  stylesheets: string[]
  modulePreloads: string[]
}

const MAIN_ENTRY = 'client/main.tsx'
export const SHARE_ISLAND_ENTRY = 'client/share-island.tsx'
const DASHBOARD_SHELL_ENTRY = 'client/pages/dashboard-shell.tsx'

/** What **Extract text** on an image share page calls on the island entry. */
export const SHARE_ISLAND_OCR_EXPORT = 'openOcrDialog'

/**
 * Every export of the island entry that a share page calls after importing
 * it. An app build drops entry exports unless told to keep them, so
 * vite.config.ts keeps them and fails the build when one is missing.
 */
export const SHARE_ISLAND_EXPORTS: readonly string[] = [SHARE_ISLAND_OCR_EXPORT]

const SPA_ROUTE_ENTRIES: Record<string, string> = {
  '/dashboard': 'client/pages/dashboard-files.tsx',
  '/dashboard/upload': 'client/pages/dashboard-upload.tsx',
  '/dashboard/paste': 'client/pages/dashboard-paste.tsx',
  '/dashboard/urls': 'client/pages/dashboard-urls.tsx',
  '/dashboard/profile': 'client/pages/dashboard-profile.tsx',
  '/dashboard/users': 'client/pages/dashboard-users.tsx',
  '/dashboard/roles': 'client/pages/dashboard-roles.tsx',
  '/dashboard/audit': 'client/pages/dashboard-audit.tsx',
  '/dashboard/settings': 'client/pages/dashboard-settings.tsx',
  '/auth/login': 'client/pages/auth-login.tsx',
  '/auth/register': 'client/pages/auth-register.tsx',
  '/auth/forgot-password': 'client/pages/auth-forgot-password.tsx',
  '/auth/reset-password': 'client/pages/auth-reset-password.tsx',
  '/auth/verify-email': 'client/pages/auth-verify-email.tsx',
  '/auth/connect': 'client/pages/auth-connect.tsx',
  '/setup': 'client/pages/setup.tsx',
}

function activeRouteEntryKeys(pathname: string | undefined): string[] {
  const routeEntry = pathname && SPA_ROUTE_ENTRIES[pathname]
  if (!routeEntry) return []
  return pathname.startsWith('/dashboard')
    ? [DASHBOARD_SHELL_ENTRY, routeEntry]
    : [routeEntry]
}

let cachedManifest: ViteManifest | null | undefined
const entryAssetsCache = new Map<string, EntryAssets>()
let cachedFontPreloadHref: string | null | undefined

function manifestPath(): string {
  return path.resolve(process.cwd(), 'dist/client/.vite/manifest.json')
}

function isDevMode(): boolean {
  return process.env.NODE_ENV === 'development'
}

function withLeadingSlash(assetPath: string): string {
  return assetPath.startsWith('/') ? assetPath : `/${assetPath}`
}

function loadManifest(): ViteManifest | null {
  if (cachedManifest !== undefined) return cachedManifest
  try {
    const raw = readFileSync(manifestPath(), 'utf8')
    cachedManifest = JSON.parse(raw) as ViteManifest
  } catch {
    // Only memoize a missing manifest in production so builds/tests that
    // create dist/client later can be picked up without stale misses.
    if (process.env.NODE_ENV === 'production') {
      cachedManifest = null
    }
    return null
  }
  return cachedManifest
}

/** For tests: use this manifest, or read the built one again. */
export function setAssetManifestForTest(manifest?: ViteManifest): void {
  cachedManifest = manifest
  entryAssetsCache.clear()
  cachedFontPreloadHref = undefined
}

/**
 * What a page loads for an entry: its own script, then the chunks it and
 * `extraKeys` import, to preload.
 */
function entryAssets(
  entryKey: string,
  extraKeys: readonly string[] = []
): EntryAssets {
  if (isDevMode()) {
    return {
      scripts: ['/@vite/client', `/${entryKey}`],
      stylesheets: [],
      modulePreloads: [],
    }
  }
  const cacheKey =
    extraKeys.length === 0 ? entryKey : `${entryKey}\0${extraKeys.join('\0')}`
  if (cachedManifest !== undefined) {
    const cached = entryAssetsCache.get(cacheKey)
    if (cached) return cached
  }
  const manifest = loadManifest() ?? {}
  const chunks = new Set<ViteManifestEntry>()
  const walk = (keys: readonly string[] = []) => {
    for (const key of keys) {
      const chunk = manifest[key]
      if (!chunk || chunks.has(chunk)) continue
      chunks.add(chunk)
      walk(chunk.imports)
    }
  }
  walk([entryKey, ...extraKeys])

  const files = [...new Set([...chunks].map((chunk) => chunk.file))]
  const css = new Set([...chunks].flatMap((chunk) => chunk.css ?? []))
  const result: EntryAssets = {
    scripts: files.slice(0, 1).map(withLeadingSlash),
    stylesheets: [...css].map(withLeadingSlash),
    modulePreloads: files.slice(1).map(withLeadingSlash),
  }
  if (cachedManifest !== undefined) {
    entryAssetsCache.set(cacheKey, result)
  }
  return result
}

/** Vite React Refresh preamble required only during Vite dev mode. */
export function getDevReactRefreshHead(): string {
  if (!isDevMode()) return ''
  return `<script type="module">
import RefreshRuntime from '/@react-refresh'
RefreshRuntime.injectIntoGlobalHook(window)
window.$RefreshReg$ = () => {}
window.$RefreshSig$ = () => (type) => type
window.__vite_plugin_react_preamble_installed__ = true
</script>`
}

/** Assets for the full React SPA (`client/main.tsx`), preloading the active route. */
export function getSpaAssets(pathname?: string): EntryAssets {
  return entryAssets(MAIN_ENTRY, activeRouteEntryKeys(pathname))
}

/** Stylesheets of the public pages, which don't load the app's scripts. */
export function getSharePageStylesheets(): string[] {
  return isDevMode()
    ? ['/app/globals.css']
    : entryAssets(MAIN_ENTRY).stylesheets
}

const LATIN_FONT = 'app/fonts/Inter-latin.woff2'

/**
 * The Latin Inter file every page preloads, at the address the stylesheet
 * loads it from: the build's hashed copy, or the source file in dev.
 */
export function getFontPreloadHref(): string | null {
  if (isDevMode()) return `/${LATIN_FONT}`
  if (cachedManifest !== undefined && cachedFontPreloadHref !== undefined) {
    return cachedFontPreloadHref
  }
  const entry = loadManifest()?.[LATIN_FONT]
  const href = entry ? withLeadingSlash(entry.file) : null
  if (cachedManifest !== undefined) {
    cachedFontPreloadHref = href
  }
  return href
}

/** Assets for the share island (`client/share-island.tsx`). */
export function getShareIslandAssets(): EntryAssets {
  return entryAssets(SHARE_ISLAND_ENTRY)
}

/** The island's script, for the OCR dialog to import on a click. */
export function getShareIslandEntryUrl(): string | null {
  return getShareIslandAssets().scripts.at(-1) ?? null
}
