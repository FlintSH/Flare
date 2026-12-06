import { notFound } from 'next/navigation'

import { PluginEditor } from '@/components/plugins/plugin-editor'

import { prisma } from '@/lib/database/prisma'
import { getDocumentationUrl } from '@/lib/documentation'
import { pluginsOn } from '@/lib/plugins/switch'
import { getBuildInfo } from '@/lib/releases'

import { requireDashboardPage } from '../../../page-access'

/** Edit code: the installed source, applied as an update after its review. */
export default async function EditPluginPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  await requireDashboardPage('/dashboard/plugins')
  const plugin = await prisma.plugin.findUnique({
    where: { id: (await params).id },
    select: { id: true, name: true, version: true, source: true },
  })
  if (!plugin) notFound()
  return (
    <PluginEditor
      plugin={plugin}
      reference={getDocumentationUrl(getBuildInfo(), 'write-plugins')}
      off={!pluginsOn()}
    />
  )
}
