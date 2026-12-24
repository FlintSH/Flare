import type { SpaBootstrapPayload } from '@/client/bootstrap'

import { initialThemeStyles } from '@/components/theme/initial-theme-styles'

import { type FlareConfig, getConfigOrDefaults } from '@/lib/config'
import {
  type HeadElement,
  customStylesheet,
  headElements,
} from '@/lib/customization/custom-code'
import { RECOVERY_APPEARANCE } from '@/lib/customization/defaults'
import { faviconUrl } from '@/lib/customization/favicon'
import { htmlResponse } from '@/lib/http/document'

import {
  escapeAttr,
  escapeHtml,
  escapeStyleContent,
  serializeJsonForScript,
} from './escape'
import {
  getDevReactRefreshHead,
  getFontPreloadHref,
  getSharePageStylesheets,
  getSpaAssets,
} from './manifest'

const HTML_ATTR_NAMES: Record<string, string> = {
  charSet: 'charset',
  className: 'class',
  crossOrigin: 'crossorigin',
  fetchPriority: 'fetchpriority',
  hrefLang: 'hreflang',
  httpEquiv: 'http-equiv',
  imageSizes: 'imagesizes',
  imageSrcSet: 'imagesrcset',
  itemID: 'itemid',
  itemProp: 'itemprop',
  itemRef: 'itemref',
  itemScope: 'itemscope',
  itemType: 'itemtype',
  noModule: 'nomodule',
  referrerPolicy: 'referrerpolicy',
  tabIndex: 'tabindex',
}

const VOID_HEAD_TAGS = new Set(['base', 'link', 'meta'])

interface FaviconLink {
  href: string
  type: 'image/png' | 'image/svg+xml'
}

/**
 * Link one icon only. Given both, browsers picked differently, so a custom
 * favicon showed in some browsers and Flare's own icon in others.
 */
export function resolveFaviconLink(config: FlareConfig): FaviconLink {
  const favicon = faviconUrl(config.settings.appearance.favicon)
  return favicon
    ? { href: favicon, type: 'image/png' }
    : { href: '/icon.svg', type: 'image/svg+xml' }
}

function renderHeadElement({ tag, props, content }: HeadElement): string {
  const attrs: string[] = []
  for (const [key, value] of Object.entries(props)) {
    const attrName = HTML_ATTR_NAMES[key] ?? key
    if (value === true) {
      attrs.push(attrName)
    } else {
      attrs.push(`${attrName}="${escapeAttr(value)}"`)
    }
  }
  const open = attrs.length > 0 ? `<${tag} ${attrs.join(' ')}>` : `<${tag}>`
  if (VOID_HEAD_TAGS.has(tag)) return open
  if (tag === 'title') return `${open}${escapeHtml(content ?? '')}</title>`
  return `${open}${content ?? ''}</${tag}>`
}

/**
 * Render the administrator's custom head elements followed by the rewritten
 * custom stylesheet. Returns an empty string in appearance recovery mode.
 */
export function renderCustomHeadHtml(
  config: FlareConfig,
  recovery = false
): string {
  if (recovery) return ''
  const { customCSS, customHead } = config.settings.advanced
  const headHtml = headElements(customHead).map(renderHeadElement).join('')
  const css = customStylesheet(customCSS)
  const cssHtml = css
    ? `<style id="custom-css" data-custom-css="true">${escapeStyleContent(css)}</style>`
    : ''
  return `${headHtml}${cssHtml}`
}

/**
 * Sets light or dark before the CSS paints. `localStorage.theme` is what
 * `next-themes` last applied, which on the dashboard is the signed-in person's
 * own theme. Public pages pass `followSavedTheme: false` and show the
 * instance's mode to everyone.
 */
function renderThemeClassScript(
  config: FlareConfig,
  recovery = false,
  { followSavedTheme = true }: { followSavedTheme?: boolean } = {}
): string {
  const appearance = recovery
    ? RECOVERY_APPEARANCE
    : config.settings.customization.published
  const defaultTheme = appearance.theme.enabled
    ? appearance.theme.defaultMode
    : config.settings.appearance.theme
  const defaultLiteral =
    defaultTheme === 'light'
      ? "'light'"
      : defaultTheme === 'system'
        ? "'system'"
        : "'dark'"
  const initialMode = followSavedTheme
    ? `localStorage.getItem('theme')||${defaultLiteral}`
    : defaultLiteral
  return `<script>(function(){try{var d=document.documentElement,t=${initialMode};var m=t==='system'?(window.matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light'):t;d.classList.remove('light','dark');if(m==='dark'||m==='light'){d.classList.add(m);d.style.colorScheme=m;}}catch(e){}})();</script>`
}

/**
 * Compute body classes. While custom CSS mentions `font-family`, body text
 * follows the studio's Typeface rule, which `font-sans` would outrank.
 */
function bodyClassName(config: FlareConfig, recovery = false): string {
  const hasCustomFont =
    !recovery && config.settings.advanced.customCSS.includes('font-family')
  return `${hasCustomFont ? '' : 'font-sans '}min-h-screen flex flex-col`
}

interface DocumentRenderOptions {
  config: FlareConfig
  recovery?: boolean
  title?: string
  description?: string
  headExtra?: string
  stylesheets?: string[]
  modulePreloads?: string[]
  scripts?: string[]
  includeDevRefresh?: boolean
  /** Start from the mode the app saved; see {@link renderThemeClassScript}. */
  followSavedTheme?: boolean
  bodyHtml: string
}

/**
 * Render a complete HTML5 document with Flare's font preload, favicon,
 * theme variables, custom code, and optional scripts.
 */
function renderDocumentHtml({
  config,
  recovery = false,
  title,
  description,
  headExtra = '',
  stylesheets = [],
  modulePreloads = [],
  scripts = [],
  includeDevRefresh = false,
  followSavedTheme = true,
  bodyHtml,
}: DocumentRenderOptions): string {
  const favicon = resolveFaviconLink(config)
  const themeCss = escapeStyleContent(initialThemeStyles(config, recovery))
  const customHead = renderCustomHeadHtml(config, recovery)
  const themeScript = renderThemeClassScript(config, recovery, {
    followSavedTheme,
  })
  const bodyClass = bodyClassName(config, recovery)

  const headParts: string[] = [
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
  ]

  if (title !== undefined) {
    headParts.push(`<title>${escapeHtml(title)}</title>`)
  }
  if (description) {
    headParts.push(
      `<meta name="description" content="${escapeAttr(description)}">`
    )
  }

  const fontHref = getFontPreloadHref()
  if (fontHref) {
    headParts.push(
      `<link rel="preload" as="font" type="font/woff2" crossorigin href="${escapeAttr(fontHref)}">`
    )
  }
  headParts.push(
    `<link rel="icon" href="${escapeAttr(favicon.href)}" type="${escapeAttr(favicon.type)}">`
  )

  for (const href of stylesheets) {
    headParts.push(`<link rel="stylesheet" href="${escapeAttr(href)}">`)
  }
  for (const href of modulePreloads) {
    headParts.push(`<link rel="modulepreload" href="${escapeAttr(href)}">`)
  }

  headParts.push(
    `<style id="theme-initializer">${themeCss}</style>`,
    themeScript
  )

  if (customHead) {
    headParts.push(customHead)
  }
  if (headExtra) {
    headParts.push(headExtra)
  }
  if (includeDevRefresh) {
    const refresh = getDevReactRefreshHead()
    if (refresh) headParts.push(refresh)
  }

  const scriptTags = scripts
    .map((src) => `<script type="module" src="${escapeAttr(src)}"></script>`)
    .join('\n')

  return `<!DOCTYPE html>
<html lang="en">
<head>
${headParts.join('\n')}
</head>
<body class="${escapeAttr(bodyClass)}">
${bodyHtml}${scriptTags ? `\n${scriptTags}` : ''}
</body>
</html>`
}

interface SpaShellOptions {
  title?: string
  description?: string
  bootstrap: Partial<SpaBootstrapPayload> & { path?: string }
  recovery?: boolean
  headExtra?: string
  config?: FlareConfig
}

/**
 * Render the HTML shell for Flare's React 19 SPA (`/dashboard*`, `/auth*`, `/setup*`).
 */
export async function renderSpaShell(
  options: SpaShellOptions
): Promise<Response> {
  const { title, description, bootstrap, recovery = false, headExtra } = options
  const config = options.config ?? (await getConfigOrDefaults())
  const brand = config.settings.customization.published.brand
  const resolvedTitle = title ?? brand.name
  const resolvedDescription =
    description === undefined ? brand.tagline : description

  const assets = getSpaAssets(bootstrap.path)
  const bootstrapJson = serializeJsonForScript(bootstrap)
  const bodyHtml = `<div id="root"></div>\n<script id="__FLARE_BOOTSTRAP__" type="application/json">${bootstrapJson}</script>`

  const html = renderDocumentHtml({
    config,
    recovery,
    title: resolvedTitle,
    description: resolvedDescription || undefined,
    headExtra,
    stylesheets: assets.stylesheets,
    modulePreloads: assets.modulePreloads,
    scripts: assets.scripts,
    includeDevRefresh: true,
    bodyHtml,
  })

  return htmlResponse(html)
}

/**
 * Render a page outside the app (shares, shared folders, 404). These look the
 * same to every visitor, so they show the instance's theme mode even to
 * someone who chose another one for their dashboard.
 */
export function renderZeroJsDocument(options: {
  config: FlareConfig
  title?: string
  description?: string
  headExtra?: string
  bodyHtml: string
  extraStylesheets?: string[]
  extraModulePreloads?: string[]
  extraScripts?: string[]
  includeDevRefresh?: boolean
}): string {
  const baseStyles = getSharePageStylesheets()
  const stylesheets = Array.from(
    new Set([...baseStyles, ...(options.extraStylesheets ?? [])])
  )

  return renderDocumentHtml({
    config: options.config,
    title: options.title,
    description: options.description,
    headExtra: options.headExtra,
    stylesheets,
    modulePreloads: options.extraModulePreloads,
    scripts: options.extraScripts,
    includeDevRefresh: options.includeDevRefresh,
    followSavedTheme: false,
    bodyHtml: options.bodyHtml,
  })
}
