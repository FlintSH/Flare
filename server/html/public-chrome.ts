import type { FilePasswordProblem } from '@/components/auth/file-password-problem'
import {
  pagePanelClassName,
  publicChipClassName,
  publicColumnClassName,
} from '@/components/shared/public-classes'
import { buttonVariants } from '@/components/ui/button-variants'

import type { AppearanceDocument } from '@/lib/customization/schema'
import { cn } from '@/lib/utils'

import { escapeAttr, escapeHtml } from './escape'
import { icon } from './icons'

export interface PublicBackLinkTarget {
  href: string
  label: string
}

const PUBLIC_HEADER_BRAND_LINK_CLASS = cn(
  publicChipClassName,
  'max-w-[50%] shrink-0 pl-2.5 pr-3.5 transition-colors hover:bg-card sm:pl-3.5 sm:pr-[1.125rem]'
)
const PUBLIC_HEADER_INNER_CLASS = cn(
  publicColumnClassName,
  'flex items-center justify-between gap-2 sm:gap-4'
)
const FOOTER_GITHUB_BUTTON_CLASS = cn(
  buttonVariants({ variant: 'outline', size: 'sm' }),
  'h-9 shrink-0 bg-background/60 sm:h-8'
)
const FOOTER_PANEL_CLASS = cn(
  pagePanelClassName,
  'flex flex-col items-start justify-between gap-3 py-4 sm:flex-row sm:items-center px-6'
)
const PUBLIC_STATE_MAIN_WITH_FOOTER_CLASS = cn(
  'relative z-10 flex flex-1 flex-col pt-5 sm:pt-6'
)
const PUBLIC_STATE_MAIN_NO_FOOTER_CLASS = cn(
  'relative z-10 flex flex-1 flex-col pt-5 sm:pt-6',
  'pb-5 sm:pb-6'
)
const PUBLIC_STATE_COLUMN_CLASS = cn(
  publicColumnClassName,
  'flex flex-1 flex-col'
)
const PASSWORD_INPUT_CLASS =
  'flex h-11 w-full rounded-md border border-control bg-transparent px-3 py-1 text-base shadow-sm transition-colors file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-foreground placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-50 aria-[invalid=true]:border-danger aria-[invalid=true]:focus-visible:outline-danger md:text-sm'
const PASSWORD_SUBMIT_CLASS = cn(
  buttonVariants({ variant: 'default', size: 'default' }),
  'mt-2 h-11 w-full'
)
const PASSWORD_ALERT_BASE_CLASS =
  'relative w-full rounded-xl border px-4 py-3 text-sm leading-relaxed text-foreground [&>svg]:absolute [&>svg]:left-4 [&>svg]:top-[0.875rem] [&>svg]:h-4 [&>svg]:w-4 [&>svg~*]:pl-7'
const PASSWORD_ALERT_INVALID_CLASS = cn(
  PASSWORD_ALERT_BASE_CLASS,
  'border-danger/30 bg-danger/10 [&>svg]:text-danger'
)
const PASSWORD_ALERT_WARNING_CLASS = cn(
  PASSWORD_ALERT_BASE_CLASS,
  'border-warning/30 bg-warning/10 [&>svg]:text-warning'
)

const PLAIN_BACKGROUND_HTML =
  '<div class="fixed inset-0 -z-10 bg-background"></div>'
const GRID_BACKGROUND_HTML = `<div class="fixed inset-0 -z-10 bg-background" style="background-image:linear-gradient(hsl(var(--border) / .4) 1px, transparent 1px), linear-gradient(90deg, hsl(var(--border) / .4) 1px, transparent 1px);background-size:48px 48px"></div>`
const DEFAULT_BACKGROUND_HTML = `<div class="fixed inset-0 -z-10">
<div class="absolute inset-0 bg-gradient-to-br from-background via-background to-background/95"></div>
<div class="absolute inset-0 bg-gradient-to-tr from-primary/[.08] via-transparent to-transparent dark:from-primary/[.02]"></div>
<div class="absolute inset-0 bg-gradient-to-bl from-transparent via-transparent to-secondary/[.06]"></div>
<div class="absolute inset-0 bg-gradient-to-r from-transparent via-accent/[.04] to-transparent"></div>
<div class="absolute inset-0 bg-radial-gradient from-primary/[.025] via-transparent to-background/50"></div>
<div class="absolute inset-0 opacity-[0.015] mix-blend-overlay" style="background-image:url(&quot;data:image/svg+xml,%3Csvg viewBox='0 0 256 256' xmlns='http://www.w3.org/2000/svg'%3E%3Cfilter id='noiseFilter'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.9' numOctaves='4' stitchTiles='stitch'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23noiseFilter)'/%3E%3C/svg%3E&quot;)"></div>
</div>`

const dynamicBackgroundCache = new WeakMap<AppearanceDocument, string>()
const instanceBrandCache = new WeakMap<AppearanceDocument, string>()
const footerCache = new WeakMap<AppearanceDocument, string>()

export function renderDynamicBackground(
  appearance: AppearanceDocument
): string {
  const frozen = Object.isFrozen(appearance)
  if (frozen) {
    const cached = dynamicBackgroundCache.get(appearance)
    if (cached !== undefined) return cached
  }
  const { theme } = appearance
  const html =
    theme.enabled && theme.background === 'plain'
      ? PLAIN_BACKGROUND_HTML
      : theme.enabled && theme.background === 'grid'
        ? GRID_BACKGROUND_HTML
        : DEFAULT_BACKGROUND_HTML
  if (frozen) dynamicBackgroundCache.set(appearance, html)
  return html
}

function renderInstanceBrand(appearance: AppearanceDocument): string {
  const frozen = Object.isFrozen(appearance)
  if (frozen) {
    const cached = instanceBrandCache.get(appearance)
    if (cached !== undefined) return cached
  }
  const { brand } = appearance
  const light = brand.logoLight || brand.logoDark
  const dark = brand.logoDark || brand.logoLight
  const logoHtml = light
    ? `<img src="${escapeAttr(light)}" alt="" class="object-contain shrink-0 dark:hidden h-6 w-6"><img src="${escapeAttr(dark)}" alt="" class="object-contain shrink-0 hidden dark:block h-6 w-6">`
    : `<img src="/icon.svg" width="24" height="24" alt="" class="shrink-0 h-6 w-6">`

  const html = `<span class="inline-flex items-center gap-2.5 min-w-0" data-flare-brand="">${logoHtml}<span class="min-w-0"><span class="flare-text block truncate text-lg font-medium">${escapeHtml(brand.name)}</span></span></span>`
  if (frozen) instanceBrandCache.set(appearance, html)
  return html
}

export function renderPublicHeader(
  appearance: AppearanceDocument,
  trailingHtml = ''
): string {
  return `<header class="relative z-20 pt-4 sm:pt-6">
<div class="${PUBLIC_HEADER_INNER_CLASS}">
<a href="/dashboard" class="${PUBLIC_HEADER_BRAND_LINK_CLASS}">${renderInstanceBrand(appearance)}</a>${trailingHtml}
</div>
</header>`
}

export function renderPublicBackLink(target: PublicBackLinkTarget): string {
  return `<div class="flex min-w-0">
<a href="${escapeAttr(target.href)}" class="inline-flex min-w-0 items-center gap-1.5 rounded-md text-sm font-medium text-muted-foreground transition-colors hover:text-foreground">
${icon('arrowLeft', 'h-4 w-4 shrink-0')}
<span class="truncate">Back to ${escapeHtml(target.label)}</span>
</a>
</div>`
}

export function renderFooter(appearance: AppearanceDocument): string {
  const frozen = Object.isFrozen(appearance)
  if (frozen) {
    const cached = footerCache.get(appearance)
    if (cached !== undefined) return cached
  }
  const html = `<footer class="relative z-10 mx-auto w-full max-w-7xl px-4 py-6">
<div class="${FOOTER_PANEL_CLASS}">
<p class="text-balance text-sm leading-relaxed text-muted-foreground">${escapeHtml(appearance.brand.footerText)}</p>
<a href="https://github.com/FlintSH/flare" target="_blank" rel="noopener noreferrer" data-flare-control="" class="${FOOTER_GITHUB_BUTTON_CLASS}">${icon('github')}View on GitHub</a>
</div>
</footer>`
  if (frozen) footerCache.set(appearance, html)
  return html
}

export function renderPublicState({
  appearance,
  iconHtml,
  title,
  description,
  bodyHtml,
  showFooter,
  backLink,
}: {
  appearance: AppearanceDocument
  iconHtml?: string
  title: string
  description: string
  bodyHtml: string
  showFooter: boolean
  backLink?: PublicBackLinkTarget | null
}): string {
  const mainClass = showFooter
    ? PUBLIC_STATE_MAIN_WITH_FOOTER_CLASS
    : PUBLIC_STATE_MAIN_NO_FOOTER_CLASS
  const iconTile = iconHtml
    ? `<div class="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl border bg-muted/30 text-foreground [&_svg]:h-6 [&_svg]:w-6">${iconHtml}</div>`
    : ''

  return `<div class="relative isolate flex min-h-dvh flex-col">
${renderDynamicBackground(appearance)}
${renderPublicHeader(appearance)}
<main class="${mainClass}">
<div class="${PUBLIC_STATE_COLUMN_CLASS}">
<div class="flex flex-1 items-center justify-center">
<div class="flex w-full max-w-[400px] flex-col gap-3">
${backLink ? renderPublicBackLink(backLink) : ''}
<section aria-labelledby="public-state-title" class="w-full max-w-[400px] rounded-2xl border border-border/60 bg-panel p-6 shadow-sm" data-flare-surface="">
${iconTile}
<div class="mb-6 space-y-2 text-center">
<h1 id="public-state-title" class="text-balance text-2xl font-semibold tracking-tight">${escapeHtml(title)}</h1>
<p class="text-balance text-sm leading-relaxed text-muted-foreground">${escapeHtml(description)}</p>
</div>
${bodyHtml}
</section>
</div>
</div>
</div>
</main>
${showFooter ? renderFooter(appearance) : ''}
</div>`
}

export function renderFilePasswordForm(
  action: string,
  problem: FilePasswordProblem | null
): string {
  const invalid = problem?.kind === 'invalid'
  const alertHtml = problem
    ? `<div id="share-password-error" role="alert" class="${invalid ? PASSWORD_ALERT_INVALID_CLASS : PASSWORD_ALERT_WARNING_CLASS}">${invalid ? icon('alertCircle') : icon('clock')}<div class="text-pretty text-sm leading-relaxed [overflow-wrap:anywhere]">${escapeHtml(problem.message)}</div></div>`
    : ''

  return `<form method="GET" class="flex flex-col gap-4" action="${escapeAttr(action)}">
<div class="space-y-2">
<label for="share-password" class="text-sm font-medium leading-snug peer-disabled:cursor-not-allowed peer-disabled:opacity-70">File password</label>
<input id="share-password" type="password" name="password" autocomplete="current-password" class="${PASSWORD_INPUT_CLASS}" data-flare-control=""${invalid ? ' aria-invalid="true"' : ''}${problem ? ' aria-describedby="share-password-error"' : ''} required autofocus>
</div>
${alertHtml}
<button type="submit" data-flare-control="" class="${PASSWORD_SUBMIT_CLASS}">Access file</button>
</form>`
}
