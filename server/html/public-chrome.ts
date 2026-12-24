import type { FilePasswordProblem } from '@/components/auth/file-password-problem'
import type { PublicBackLinkTarget } from '@/components/customization/share-layout'
import { buttonVariants } from '@/components/ui/button-variants'

import type { AppearanceDocument } from '@/lib/customization/schema'
import { cn } from '@/lib/utils'

import { escapeAttr, escapeHtml } from './escape'
import { iconSvg } from './icons'

export const publicColumnClassName = 'mx-auto w-full min-w-0 max-w-7xl px-4'

export const publicChipClassName =
  'inline-flex h-10 min-w-0 max-w-full items-center rounded-full border border-border/60 bg-panel px-3 shadow-sm sm:px-4'

export const pagePanelClassName =
  'rounded-2xl border border-border/60 bg-panel p-4 sm:p-6 shadow-sm'

export function renderDynamicBackground(
  appearance: AppearanceDocument
): string {
  const { theme } = appearance
  if (theme.enabled && theme.background === 'plain') {
    return '<div class="fixed inset-0 -z-10 bg-background"></div>'
  }
  if (theme.enabled && theme.background === 'grid') {
    return `<div class="fixed inset-0 -z-10 bg-background" style="background-image:linear-gradient(hsl(var(--border) / .4) 1px, transparent 1px), linear-gradient(90deg, hsl(var(--border) / .4) 1px, transparent 1px);background-size:48px 48px"></div>`
  }
  return `<div class="fixed inset-0 -z-10">
<div class="absolute inset-0 bg-gradient-to-br from-background via-background to-background/95"></div>
<div class="absolute inset-0 bg-gradient-to-tr from-primary/[.08] via-transparent to-transparent dark:from-primary/[.02]"></div>
<div class="absolute inset-0 bg-gradient-to-bl from-transparent via-transparent to-secondary/[.06]"></div>
<div class="absolute inset-0 bg-gradient-to-r from-transparent via-accent/[.04] to-transparent"></div>
<div class="absolute inset-0 bg-radial-gradient from-primary/[.025] via-transparent to-background/50"></div>
<div class="absolute inset-0 opacity-15">
<div class="absolute top-1/4 left-1/4 w-96 h-96 bg-gradient-radial from-primary/20 to-transparent rounded-full blur-3xl dark:from-primary/10"></div>
<div class="absolute bottom-1/3 right-1/4 w-80 h-80 bg-gradient-radial from-accent/15 to-transparent rounded-full blur-3xl"></div>
<div class="absolute top-1/2 right-1/3 w-64 h-64 bg-gradient-radial from-secondary/20 to-transparent rounded-full blur-2xl"></div>
</div>
<div class="absolute inset-0 opacity-[0.012]" style="background-image:linear-gradient(hsl(var(--muted-foreground)) 1px, transparent 1px), linear-gradient(90deg, hsl(var(--muted-foreground)) 1px, transparent 1px);background-size:60px 60px"></div>
<div class="absolute inset-0 opacity-[0.015] mix-blend-overlay" style="background-image:url(&quot;data:image/svg+xml,%3Csvg viewBox='0 0 256 256' xmlns='http://www.w3.org/2000/svg'%3E%3Cfilter id='noiseFilter'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.9' numOctaves='4' stitchTiles='stitch'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23noiseFilter)'/%3E%3C/svg%3E&quot;)"></div>
</div>`
}

export function renderInstanceBrand(appearance: AppearanceDocument): string {
  const { brand } = appearance
  const light = brand.logoLight || brand.logoDark
  const dark = brand.logoDark || brand.logoLight
  const logoHtml = light
    ? `<img src="${escapeAttr(light)}" alt="" class="object-contain shrink-0 dark:hidden h-6 w-6"><img src="${escapeAttr(dark)}" alt="" class="object-contain shrink-0 hidden dark:block h-6 w-6">`
    : `<img src="/icon.svg" width="24" height="24" alt="Flare Logo" class="shrink-0 h-6 w-6">`

  return `<span class="inline-flex items-center gap-2.5 min-w-0" data-flare-brand="">${logoHtml}<span class="min-w-0"><span class="flare-text block truncate text-lg font-medium">${escapeHtml(brand.name)}</span></span></span>`
}

export function renderPublicHeader(
  appearance: AppearanceDocument,
  trailingHtml = ''
): string {
  const brandLinkClass = cn(
    publicChipClassName,
    'max-w-[50%] shrink-0 pl-2.5 pr-3.5 transition-colors hover:bg-card focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background sm:pl-3.5 sm:pr-[1.125rem]'
  )
  return `<header class="relative z-20 pt-4 sm:pt-6">
<div class="${cn(publicColumnClassName, 'flex items-center justify-between gap-2 sm:gap-4')}">
<a href="/dashboard" class="${brandLinkClass}">${renderInstanceBrand(appearance)}</a>${trailingHtml}
</div>
</header>`
}

export function renderPublicBackLink(target: PublicBackLinkTarget): string {
  return `<div class="flex min-w-0">
<a href="${escapeAttr(target.href)}" class="inline-flex min-w-0 items-center gap-1.5 rounded-md text-sm font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background">
${iconSvg.arrowLeft('h-4 w-4 shrink-0')}
<span class="truncate">Back to ${escapeHtml(target.label)}</span>
</a>
</div>`
}

export function renderFooter(appearance: AppearanceDocument): string {
  const githubBtnClass = cn(
    buttonVariants({ variant: 'outline', size: 'sm' }),
    'h-9 shrink-0 bg-background/60 sm:h-8'
  )
  return `<footer class="relative z-10 mx-auto w-full max-w-7xl px-4 py-6">
<div class="${cn(pagePanelClassName, 'flex flex-col items-start justify-between gap-3 py-4 sm:flex-row sm:items-center px-6')}">
<p class="text-balance text-sm leading-relaxed text-muted-foreground">${escapeHtml(appearance.brand.footerText)}</p>
<a href="https://github.com/FlintSH/flare" target="_blank" rel="noopener noreferrer" data-flare-control="" class="${githubBtnClass}">${iconSvg.github()}View on GitHub</a>
</div>
</footer>`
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
  const mainClass = cn(
    'relative z-10 flex flex-1 flex-col pt-5 sm:pt-6',
    !showFooter && 'pb-5 sm:pb-6'
  )
  const iconTile = iconHtml
    ? `<div class="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl border bg-muted/30 text-foreground [&_svg]:h-6 [&_svg]:w-6">${iconHtml}</div>`
    : ''

  return `<div class="relative isolate flex min-h-dvh flex-col">
${renderDynamicBackground(appearance)}
${renderPublicHeader(appearance)}
<main class="${mainClass}">
<div class="${cn(publicColumnClassName, 'flex flex-1 flex-col')}">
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
  const inputClass =
    'flex h-11 w-full rounded-md border border-control bg-transparent px-3 py-1 text-base shadow-sm transition-colors file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:cursor-not-allowed disabled:opacity-50 aria-[invalid=true]:border-danger aria-[invalid=true]:focus-visible:ring-danger md:text-sm'
  const submitClass = cn(
    buttonVariants({ variant: 'default', size: 'default' }),
    'mt-2 h-11 w-full'
  )

  const alertHtml = problem
    ? `<div id="share-password-error" role="alert" class="${cn(
        'relative w-full rounded-xl border px-4 py-3 text-sm leading-relaxed text-foreground [&>svg]:absolute [&>svg]:left-4 [&>svg]:top-[0.875rem] [&>svg]:h-4 [&>svg]:w-4 [&>svg~*]:pl-7',
        invalid
          ? 'border-danger/30 bg-danger/10 [&>svg]:text-danger'
          : 'border-warning/30 bg-warning/10 [&>svg]:text-warning'
      )}">${invalid ? iconSvg.alertCircle() : iconSvg.clock()}<div class="text-pretty text-sm leading-relaxed [overflow-wrap:anywhere]">${escapeHtml(problem.message)}</div></div>`
    : ''

  return `<form method="GET" class="flex flex-col gap-4" action="${escapeAttr(action)}">
<div class="space-y-2">
<label for="share-password" class="text-sm font-medium leading-snug peer-disabled:cursor-not-allowed peer-disabled:opacity-70">File password</label>
<input id="share-password" type="password" name="password" autocomplete="current-password" class="${inputClass}" data-flare-control=""${invalid ? ' aria-invalid="true"' : ''}${problem ? ' aria-describedby="share-password-error"' : ''} required autofocus>
</div>
${alertHtml}
<button type="submit" data-flare-control="" class="${submitClass}">Access file</button>
</form>`
}
