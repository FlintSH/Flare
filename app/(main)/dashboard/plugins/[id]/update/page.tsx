import { notFound } from 'next/navigation'

import { UpdatePluginPage } from '@/components/plugins/update-plugin-page'

import { prisma } from '@/lib/database/prisma'
import { pluginsOn } from '@/lib/plugins/switch'

import { requireDashboardPage } from '../../../page-access'

/**
 * An update's review: the editor's changes, handed over in the browser, or
 * the plugin's latest version from its link or from Flare, read when the
 * page opens. Nothing changes until the admin presses Update.
 */
export default async function UpdatePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>
  searchParams: Promise<{ from?: string | string[] }>
}) {
  await requireDashboardPage('/dashboard/plugins')
  const [{ id }, { from }] = await Promise.all([params, searchParams])
  const plugin = await prisma.plugin.findUnique({
    where: { id },
    select: { id: true, name: true },
  })
  if (!plugin) notFound()
  return (
    <UpdatePluginPage
      plugin={plugin}
      editor={from === 'editor'}
      off={!pluginsOn()}
    />
  )
}
