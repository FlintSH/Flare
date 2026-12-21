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

export interface ResolvedEntryAssets {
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

function normalizeRoutePath(pathname: string | undefined): string | null {
  if (!pathname) return null
  const withoutQuery = pathname.split('?')[0] ?? ''
  if (!withoutQuery) return null
  return withoutQuery.length > 1 && withoutQuery.endsWith('/')
    ? withoutQuery.slice(0, -1)
    : withoutQuery
}

function activeRouteEntryKeys(pathname: string | undefined): string[] {
  const normalized = normalizeRoutePath(pathname)
  if (!normalized) return []
  const routeEntry = SPA_ROUTE_ENTRIES[normalized]
  if (!routeEntry) return []
  if (normalized === '/dashboard' || normalized.startsWith('/dashboard/')) {
    return [DASHBOARD_SHELL_ENTRY, routeEntry]
  }
  return [routeEntry]
}

let cachedManifest: ViteManifest | null | undefined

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

/** Reset the in-memory Vite manifest cache (primarily for tests). */
export function resetAssetManifestCache(): void {
  cachedManifest = undefined
}

/** Inject a Vite manifest fixture directly into the cache (for unit tests without a prior client build). */
export function setAssetManifestForTest(manifest: ViteManifest | null): void {
  cachedManifest = manifest
}

function resolveProductionEntry(
  manifest: ViteManifest,
  entryKey: string,
  extraPreloadKeys: readonly string[] = []
): ResolvedEntryAssets {
  const entry = manifest[entryKey]
  if (!entry) {
    return { scripts: [], stylesheets: [], modulePreloads: [] }
  }

  const entryHref = withLeadingSlash(entry.file)
  const stylesheets: string[] = []
  const seenStylesheets = new Set<string>()
  const modulePreloads: string[] = []
  const seenPreloads = new Set<string>([entryHref])
  const visitedChunks = new Set<string>()

  const addStylesheets = (files: string[] | undefined) => {
    if (!files) return
    for (const file of files) {
      const href = withLeadingSlash(file)
      if (!seenStylesheets.has(href)) {
        seenStylesheets.add(href)
        stylesheets.push(href)
      }
    }
  }

  const walkImports = (imports: string[] | undefined) => {
    if (!imports) return
    for (const importKey of imports) {
      if (visitedChunks.has(importKey)) continue
      visitedChunks.add(importKey)
      const chunk = manifest[importKey]
      if (!chunk) continue
      const href = withLeadingSlash(chunk.file)
      if (!seenPreloads.has(href)) {
        seenPreloads.add(href)
        modulePreloads.push(href)
      }
      addStylesheets(chunk.css)
      walkImports(chunk.imports)
    }
  }

  visitedChunks.add(entryKey)
  addStylesheets(entry.css)
  walkImports(entry.imports)
  walkImports([...extraPreloadKeys])

  return {
    scripts: [entryHref],
    stylesheets,
    modulePreloads,
  }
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
export function getSpaAssets(pathname?: string): ResolvedEntryAssets {
  if (isDevMode()) {
    return {
      scripts: ['/@vite/client', `/${MAIN_ENTRY}`],
      stylesheets: [],
      modulePreloads: [],
    }
  }
  const manifest = loadManifest()
  if (!manifest) {
    return { scripts: [], stylesheets: [], modulePreloads: [] }
  }
  return resolveProductionEntry(
    manifest,
    MAIN_ENTRY,
    activeRouteEntryKeys(pathname)
  )
}

/**
 * Stylesheets needed by Zero-JS SSR pages (public shares, shared folders, 404).
 * Never emits JS module scripts.
 */
export function getSharePageStylesheets(): string[] {
  if (isDevMode()) {
    return ['/app/globals.css']
  }
  const manifest = loadManifest()
  if (!manifest) return []
  return resolveProductionEntry(manifest, MAIN_ENTRY).stylesheets
}

const LATIN_FONT = 'app/fonts/Inter-latin.woff2'

/**
 * The Latin Inter file every page preloads, at the address the stylesheet
 * loads it from: the build's hashed copy, or the source file in dev.
 */
export function getFontPreloadHref(): string | null {
  if (isDevMode()) return `/${LATIN_FONT}`
  const entry = loadManifest()?.[LATIN_FONT]
  return entry ? withLeadingSlash(entry.file) : null
}

/**
 * Where the build put a source file, such as `app/fonts/Inter-other.woff2`,
 * relative to `dist/client`. Null in dev and when the build has no copy.
 */
export function getBuiltAssetFile(source: string): string | null {
  if (isDevMode()) return null
  return loadManifest()?.[source]?.file ?? null
}

/** Assets for the progressive share island (`client/share-island.tsx`). */
export function getShareIslandAssets(): ResolvedEntryAssets {
  if (isDevMode()) {
    return {
      scripts: ['/@vite/client', `/${SHARE_ISLAND_ENTRY}`],
      stylesheets: [],
      modulePreloads: [],
    }
  }
  const manifest = loadManifest()
  if (!manifest) {
    return { scripts: [], stylesheets: [], modulePreloads: [] }
  }
  return resolveProductionEntry(manifest, SHARE_ISLAND_ENTRY)
}

/** Primary entry script URL for on-demand dynamic import (e.g., OCR modal). */
export function getShareIslandEntryUrl(): string | null {
  if (isDevMode()) return `/${SHARE_ISLAND_ENTRY}`
  const manifest = loadManifest()
  const entry = manifest?.[SHARE_ISLAND_ENTRY]
  return entry ? withLeadingSlash(entry.file) : null
}
