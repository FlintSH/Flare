import { buttonVariants } from '@/components/ui/button-variants'

import { getConfigOrDefaults } from '@/lib/config'
import { showsShareFooter } from '@/lib/customization/sharing'
import { cn } from '@/lib/utils'

import { iconSvg } from './icons'
import { renderPublicState } from './public-chrome'
import { normalizeShellConfig, renderZeroJsDocument } from './shell'

export async function renderNotFoundPage(options?: {
  status?: number
}): Promise<Response> {
  const config = normalizeShellConfig(await getConfigOrDefaults())
  const appearance = config.settings.customization.published
  // Visitors land here from expired, private or mistyped share links, so the
  // page follows share pages.
  const showFooter = showsShareFooter(
    appearance,
    config.settings.general.credits.showFooter
  )
  const buttonClass = cn(
    buttonVariants({ variant: 'default', size: 'default' }),
    'h-11 w-full'
  )
  const bodyHtml = renderPublicState({
    appearance,
    title: 'Page not found',
    description: 'Check the address or ask the sender for a new link.',
    showFooter,
    bodyHtml: `<a href="/dashboard" data-flare-control="" class="${buttonClass}">Go to your files${iconSvg.arrowRight()}</a>`,
  })

  const html = renderZeroJsDocument({
    config,
    title: 'Page not found',
    description: 'Check the address or ask the sender for a new link.',
    headExtra: '<meta name="robots" content="noindex, nofollow">',
    bodyHtml: `<div class="flex-1">${bodyHtml}</div>`,
  })

  return new Response(html, {
    status: options?.status ?? 404,
    headers: { 'Content-Type': 'text/html; charset=utf-8' },
  })
}
