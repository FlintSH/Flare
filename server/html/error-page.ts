import { buttonVariants } from '@/components/ui/button-variants'

import {
  DEFAULT_CONFIG,
  type FlareConfig,
  getConfigOrDefaults,
} from '@/lib/config'
import { htmlResponse } from '@/lib/http/document'
import { cn } from '@/lib/utils'

import { escapeAttr } from './escape'
import { renderPublicState } from './public-chrome'
import { normalizeShellConfig, renderZeroJsDocument } from './shell'

/**
 * How long the error page waits for instance settings. The error may be the
 * database itself, so the page falls back to Flare's defaults instead of
 * hanging with it.
 */
const SETTINGS_WAIT_MS = 1000

const REFRESH_ICON =
  '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="h-4 w-4" aria-hidden="true"><path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16"/><path d="M16 16h5v5"/></svg>'

async function settingsOrDefaults(): Promise<FlareConfig> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const fallback = new Promise<FlareConfig>((resolve) => {
    timer = setTimeout(() => resolve(DEFAULT_CONFIG), SETTINGS_WAIT_MS)
  })
  try {
    return await Promise.race([
      getConfigOrDefaults().catch(() => DEFAULT_CONFIG),
      fallback,
    ])
  } finally {
    clearTimeout(timer)
  }
}

/**
 * The page a visitor sees when a page request fails on the server, such as
 * during a database outage. It reloads the same address and links to the
 * files, like the app's error screen. It has no footer, because the footer
 * depends on settings that may be what failed.
 */
export async function renderServerErrorPage(
  request: Request
): Promise<Response> {
  const config = normalizeShellConfig(await settingsOrDefaults())
  const url = new URL(request.url)
  const primary = cn(
    buttonVariants({ variant: 'default', size: 'default' }),
    'h-11 w-full'
  )
  const secondary = cn(
    buttonVariants({ variant: 'outline', size: 'default' }),
    'h-11 w-full'
  )
  const bodyHtml = renderPublicState({
    appearance: config.settings.customization.published,
    title: 'Couldn’t load this page',
    description: 'Try again in a moment.',
    showFooter: false,
    bodyHtml: `<div class="flex flex-col gap-3">
<a href="${escapeAttr(url.pathname + url.search)}" data-flare-control="" class="${primary}">${REFRESH_ICON}Try again</a>
<a href="/dashboard" data-flare-control="" class="${secondary}">Go to your files</a>
</div>`,
  })
  const html = renderZeroJsDocument({
    config,
    title: 'Couldn’t load this page',
    description: 'Try again in a moment.',
    headExtra: '<meta name="robots" content="noindex, nofollow">',
    bodyHtml: `<div class="flex-1">${bodyHtml}</div>`,
  })
  return htmlResponse(html, { status: 500 })
}
