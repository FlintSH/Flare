import type { Metadata } from 'next'

import { getConfig } from '@/lib/config'

import { INSTANCE_PAGE_TITLES, type InstancePage } from './index'

/** An instance page's title, after the instance's brand. */
export async function instancePageMetadata(
  page: InstancePage
): Promise<Metadata> {
  const { brand } = (await getConfig()).settings.customization.published
  return { title: `${INSTANCE_PAGE_TITLES[page]} · ${brand.name}` }
}
