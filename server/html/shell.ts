import type { LoginPageData } from '@/client/bootstrap'

import { initialThemeStyles } from '@/components/theme/initial-theme-styles'
import { buttonVariants } from '@/components/ui/button-variants'

import { getOidcErrorMessage } from '@/lib/auth/sign-in'
import {
  DEFAULT_CONFIG,
  type FlareConfig,
  getConfigOrDefaults,
} from '@/lib/config'
import {
  type HeadElement,
  customStylesheet,
  headElements,
} from '@/lib/customization/custom-code'
import { DEFAULT_APPEARANCE } from '@/lib/customization/defaults'
import { faviconUrl } from '@/lib/customization/favicon'
import type { AppearanceDocument } from '@/lib/customization/schema'
import { htmlResponse } from '@/lib/http/document'
import { cn } from '@/lib/utils'

import {
  escapeAttr,
  escapeHtml,
  escapeStyleContent,
  serializeJsonForScript,
} from './escape'
import { iconSvg } from './icons'
import {
  getDevReactRefreshHead,
  getFontPreloadHref,
  getSharePageStylesheets,
  getSpaAssets,
} from './manifest'
import {
  publicChipClassName,
  renderDynamicBackground,
  renderInstanceBrand,
} from './public-chrome'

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

export interface FaviconLink {
  href: string
  type: 'image/png' | 'image/svg+xml'
}

/**
 * Normalize a full or partial config (including minimal test fixtures) into
 * complete settings sections for HTML rendering.
 */
export function normalizeShellConfig(
  raw: Partial<FlareConfig> | FlareConfig
): FlareConfig {
  const settings = raw.settings
  const published = settings?.customization?.published
  const appearance: AppearanceDocument = {
    ...DEFAULT_APPEARANCE,
    ...published,
    brand: { ...DEFAULT_APPEARANCE.brand, ...published?.brand },
    theme: { ...DEFAULT_APPEARANCE.theme, ...published?.theme },
    sharing: { ...DEFAULT_APPEARANCE.sharing, ...published?.sharing },
  }
  return {
    ...DEFAULT_CONFIG,
    ...raw,
    settings: {
      ...DEFAULT_CONFIG.settings,
      ...settings,
      general: {
        ...DEFAULT_CONFIG.settings.general,
        ...settings?.general,
        credits: {
          ...DEFAULT_CONFIG.settings.general.credits,
          ...settings?.general?.credits,
        },
      },
      appearance: {
        ...DEFAULT_CONFIG.settings.appearance,
        ...settings?.appearance,
        customColors: {
          ...DEFAULT_CONFIG.settings.appearance.customColors,
          ...settings?.appearance?.customColors,
        },
      },
      advanced: {
        ...DEFAULT_CONFIG.settings.advanced,
        ...settings?.advanced,
      },
      customization: {
        ...DEFAULT_CONFIG.settings.customization,
        ...settings?.customization,
        published: appearance,
      },
    },
  }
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
 * Inline light/dark class initializer run synchronously in `<head>` to prevent
 * a theme flash before CSS paints. Mirrors `next-themes` storage (`theme`) and
 * `prefers-color-scheme` resolution.
 *
 * The saved mode is the one the app last applied, which on the dashboard is
 * the signed-in person's own theme. Public pages pass `followSavedTheme:
 * false` and show the instance's mode to everyone.
 */
export function renderThemeClassScript(
  config: FlareConfig,
  recovery = false,
  { followSavedTheme = true }: { followSavedTheme?: boolean } = {}
): string {
  const appearance = recovery
    ? {
        ...DEFAULT_APPEARANCE,
        theme: { ...DEFAULT_APPEARANCE.theme, enabled: true },
      }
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
export function bodyClassName(config: FlareConfig, recovery = false): string {
  const hasCustomFont =
    !recovery && config.settings.advanced.customCSS.includes('font-family')
  return `${hasCustomFont ? '' : 'font-sans '}min-h-screen flex flex-col`
}

export interface DocumentRenderOptions {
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
export function renderDocumentHtml({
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
  const normalized = normalizeShellConfig(config)
  const favicon = resolveFaviconLink(normalized)
  const themeCss = escapeStyleContent(initialThemeStyles(normalized, recovery))
  const customHead = renderCustomHeadHtml(normalized, recovery)
  const themeScript = renderThemeClassScript(normalized, recovery, {
    followSavedTheme,
  })
  const bodyClass = bodyClassName(normalized, recovery)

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

export interface SpaShellOptions {
  title?: string
  description?: string
  bootstrap: unknown
  pathname?: string
  recovery?: boolean
  headExtra?: string
  status?: number
  headers?: HeadersInit
  config?: FlareConfig
}

const AUTH_LINK_CLASS =
  'rounded-sm font-medium text-foreground underline underline-offset-4 transition-colors hover:text-primary hover:decoration-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background'

const AUTH_INPUT_CLASS =
  'flex h-11 w-full rounded-md border border-control bg-background/50 px-3 py-1 text-base shadow-sm transition-colors file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-foreground placeholder:text-muted-foreground focus:bg-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:cursor-not-allowed disabled:opacity-50 aria-[invalid=true]:border-danger aria-[invalid=true]:focus-visible:ring-danger md:text-sm'

const BOT_ICON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="h-4 w-4" aria-hidden="true"><path d="M12 8V4H8"/><rect width="16" height="12" x="4" y="8" rx="2"/><path d="M2 14h2"/><path d="M20 14h2"/><path d="M15 13v2"/><path d="M9 13v2"/></svg>'

function readBootstrapPath(bootstrap: unknown): string | undefined {
  if (
    bootstrap &&
    typeof bootstrap === 'object' &&
    'path' in bootstrap &&
    typeof (bootstrap as { path?: unknown }).path === 'string'
  ) {
    return (bootstrap as { path: string }).path
  }
  return undefined
}

function readSsrLoginPage(bootstrap: unknown): LoginPageData | null {
  if (!bootstrap || typeof bootstrap !== 'object' || !('page' in bootstrap)) {
    return null
  }
  const page = (bootstrap as { page?: unknown }).page
  if (
    page &&
    typeof page === 'object' &&
    (page as { kind?: unknown }).kind === 'login' &&
    !(page as LoginPageData).oidcAutoRedirect
  ) {
    return page as LoginPageData
  }
  return null
}

/**
 * Render the initial `/auth/login` card directly inside `#root` so the sign-in
 * form paints immediately with HTML+CSS instead of waiting for the JS bundle.
 * Any typed credentials or early submit are handed off to React's `LoginForm`
 * when `client/main.tsx` mounts.
 */
function renderSsrLoginShell(
  appearance: AppearanceDocument,
  data: LoginPageData
): string {
  const brandLinkClass = cn(
    publicChipClassName,
    'pl-2.5 pr-3.5 transition-colors hover:bg-card focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background sm:pl-3.5 sm:pr-[1.125rem]'
  )
  const submitClass = cn(
    buttonVariants({ variant: 'default', size: 'default' }),
    'h-11 w-full'
  )
  const oidcClass = cn(
    buttonVariants({ variant: 'outline', size: 'default' }),
    'h-11 w-full'
  )

  const agentAlert = data.agentWaiting
    ? `<div role="status" class="relative mb-4 w-full rounded-xl border border-info/30 bg-info/10 px-4 py-3 text-sm leading-relaxed text-foreground [&amp;>svg]:absolute [&amp;>svg]:left-4 [&amp;>svg]:top-[0.875rem] [&amp;>svg]:h-4 [&amp;>svg]:w-4 [&amp;>svg]:text-info [&amp;>svg~*]:pl-7">${BOT_ICON_SVG}<div class="text-pretty text-sm leading-relaxed [overflow-wrap:anywhere]">Sign in to connect an agent to this account.</div></div>`
    : ''

  const errorMessage = data.errorCode
    ? getOidcErrorMessage(data.errorCode)
    : null
  const errorAlert = errorMessage
    ? `<div role="alert" class="relative w-full rounded-xl border border-danger/30 bg-danger/10 px-4 py-3 text-sm leading-relaxed text-foreground [&amp;>svg]:absolute [&amp;>svg]:left-4 [&amp;>svg]:top-[0.875rem] [&amp;>svg]:h-4 [&amp;>svg]:w-4 [&amp;>svg]:text-danger [&amp;>svg~*]:pl-7">${iconSvg.alertCircle()}<div class="text-pretty text-sm leading-relaxed [overflow-wrap:anywhere]">${escapeHtml(errorMessage)}</div></div>`
    : ''

  const recoveryLink = data.recoveryEnabled
    ? `<p class="text-right text-sm"><a href="/auth/forgot-password" class="${AUTH_LINK_CLASS}">Forgot your password?</a></p>`
    : ''

  const oidcSection = data.oidcEnabled
    ? `<div class="space-y-3 pt-5"><div class="flex items-center gap-3 pb-2 text-xs font-semibold uppercase tracking-[0.1em] text-muted-foreground"><span class="h-px flex-1 bg-border" aria-hidden="true"></span>Or<span class="h-px flex-1 bg-border" aria-hidden="true"></span></div><button type="button" data-flare-control="" class="${oidcClass}" disabled>${escapeHtml(data.oidcButtonText || 'Sign in with SSO')}</button></div>`
    : ''

  const footerContent = data.registrationsEnabled
    ? `New here? <a href="/auth/register" class="${AUTH_LINK_CLASS}">Create an account</a>`
    : escapeHtml(
        data.disabledMessage ||
          'Registration is closed. Contact your administrator for an account.'
      )

  const earlySubmitHandler =
    "event.preventDefault();var f=this,b=f.querySelector('button[type=submit]');window.__FLARE_EARLY_LOGIN__={email:(f.elements.namedItem('email')||{}).value||'',password:(f.elements.namedItem('password')||{}).value||'',submitted:true};if(b){b.disabled=true;b.textContent='Signing in\\u2026';}"

  return `<div class="flex-1"><main class="relative isolate min-h-[calc(100dvh-57px)] overflow-hidden">${renderDynamicBackground(appearance)}<div class="relative z-10 flex min-h-[calc(100dvh-57px)] items-start justify-center px-4 py-10 sm:px-6 sm:pb-12 sm:pt-[max(3rem,10vh)]"><div class="w-full max-w-[400px] space-y-6"><div class="flex justify-center"><a href="/" class="${brandLinkClass}">${renderInstanceBrand(appearance)}</a></div><section aria-labelledby="auth-title" class="w-full max-w-[400px] rounded-2xl border border-border/60 bg-panel p-6 shadow-sm" data-flare-surface=""><div class="mb-6 space-y-2 text-center"><h1 id="auth-title" class="text-balance text-2xl font-semibold tracking-tight">Sign in</h1></div>${agentAlert}<form method="post" onsubmit="${escapeAttr(earlySubmitHandler)}"><div class="space-y-4"><div class="space-y-2"><label class="text-sm font-medium leading-snug peer-disabled:cursor-not-allowed peer-disabled:opacity-70" for="email">Email address</label><input id="email" name="email" type="email" placeholder="name@example.com" required autocomplete="email" autofocus data-flare-control="" class="${AUTH_INPUT_CLASS}"></div><div class="space-y-2"><label class="text-sm font-medium leading-snug peer-disabled:cursor-not-allowed peer-disabled:opacity-70" for="password">Password</label><input id="password" name="password" type="password" required autocomplete="current-password" data-sensitive="true" data-flare-control="" class="${AUTH_INPUT_CLASS}">${recoveryLink}</div>${errorAlert}</div><div class="pt-6"><button type="submit" data-flare-control="" class="${submitClass}">Sign in</button></div>${oidcSection}<p class="mt-2 text-center text-sm"><button type="button" class="${cn(AUTH_LINK_CLASS, 'disabled:cursor-not-allowed disabled:opacity-50 inline-flex min-h-10 items-center')}">Use a passkey recovery code</button></p><div class="mt-6 border-t border-border pt-5 text-center text-sm leading-relaxed text-muted-foreground">${footerContent}</div></form></section></div></div></main></div>`
}

/**
 * Render the HTML shell for Flare's React 19 SPA (`/dashboard*`, `/auth*`, `/setup*`).
 */
export async function renderSpaShell(
  options: SpaShellOptions
): Promise<Response> {
  const {
    title,
    description,
    bootstrap,
    recovery = false,
    headExtra,
    status = 200,
    headers: extraHeaders,
  } = options
  const config = normalizeShellConfig(
    options.config ?? (await getConfigOrDefaults())
  )
  const appearance = recovery
    ? {
        ...DEFAULT_APPEARANCE,
        theme: { ...DEFAULT_APPEARANCE.theme, enabled: true },
      }
    : config.settings.customization.published
  const brand = config.settings.customization.published.brand
  const resolvedTitle = title ?? brand.name
  const resolvedDescription =
    description === undefined ? brand.tagline : description

  const pathname = options.pathname ?? readBootstrapPath(bootstrap)
  const assets = getSpaAssets(pathname)
  const bootstrapJson = serializeJsonForScript(bootstrap)
  const ssrLogin = readSsrLoginPage(bootstrap)
  const rootHtml = ssrLogin
    ? `<div id="root" data-ssr-login="1">${renderSsrLoginShell(appearance, ssrLogin)}</div>`
    : '<div id="root"></div>'
  const bodyHtml = `${rootHtml}\n<script id="__FLARE_BOOTSTRAP__" type="application/json">${bootstrapJson}</script>`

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

  return htmlResponse(html, { status, headers: extraHeaders })
}

/**
 * Render a Zero-JS static HTML page (public shares, shared folders, 404).
 * These look the same to every visitor, so they show the instance's theme
 * mode even to someone who chose another one for their dashboard.
 */
export function renderZeroJsDocument(options: {
  config: FlareConfig
  recovery?: boolean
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
    recovery: options.recovery,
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
