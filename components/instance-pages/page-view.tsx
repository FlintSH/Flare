import type { Metadata } from 'next'
import { notFound } from 'next/navigation'

import {
  PublicHeader,
  publicColumnClassName,
} from '@/components/customization/share-layout'
import { DynamicBackground } from '@/components/layout/dynamic-background'
import { Footer } from '@/components/layout/footer'
import { pagePanelClassName } from '@/components/layout/page-header'

import { getConfig } from '@/lib/config'
import { INSTANCE_PAGE_TITLES, type InstancePage } from '@/lib/instance-pages'
import { cn } from '@/lib/utils'

import { InstancePageText } from './page-text'

export async function instancePageMetadata(
  page: InstancePage
): Promise<Metadata> {
  const { brand } = (await getConfig()).settings.customization.published
  return { title: `${INSTANCE_PAGE_TITLES[page]} · ${brand.name}` }
}

/** Terms, Privacy or Contact as the instance wrote it; missing while empty. */
export async function InstancePageView({ page }: { page: InstancePage }) {
  const config = await getConfig()
  const text = config.settings.general.pages[page]
  if (!text) notFound()
  return (
    <div className="relative isolate flex min-h-dvh min-w-0 flex-col">
      <DynamicBackground />
      <PublicHeader home="/" />
      <main
        className={cn(
          publicColumnClassName,
          'relative z-10 flex-1 pt-5 sm:pt-6',
          !config.settings.general.credits.showFooter && 'pb-5 sm:pb-6'
        )}
      >
        <article
          aria-labelledby="instance-page-title"
          className={cn(pagePanelClassName, 'mx-auto max-w-2xl')}
          data-flare-surface
        >
          <h1
            id="instance-page-title"
            className="mb-5 text-2xl font-semibold tracking-tight"
          >
            {INSTANCE_PAGE_TITLES[page]}
          </h1>
          <InstancePageText text={text} />
        </article>
      </main>
      {config.settings.general.credits.showFooter && <Footer />}
    </div>
  )
}
