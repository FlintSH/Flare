import { notFound, redirect } from 'next/navigation'

import { PluginEditor } from '@/components/plugins/plugin-editor'

import { prisma } from '@/lib/database/prisma'
import { getDocumentationUrl } from '@/lib/documentation'
import { draftToEdit } from '@/lib/plugins/drafts'
import { pluginsOn } from '@/lib/plugins/switch'
import { getBuildInfo } from '@/lib/releases'

import { requireDashboardPage } from '../../../page-access'

/**
 * Edit code: the installed source, or a draft of a new version (Edit code
 * on its review), applied as an update after its review.
 */
export default async function EditPluginPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>
  searchParams: Promise<{ draft?: string | string[] }>
}) {
  await requireDashboardPage('/dashboard/plugins')
  const plugin = await prisma.plugin.findUnique({
    where: { id: (await params).id },
    select: { id: true, name: true, version: true, source: true },
  })
  if (!plugin) notFound()
  const { draft: id } = await searchParams
  const draft = typeof id === 'string' ? await draftToEdit(id, plugin.id) : null
  if (draft && !draft.ok) redirect(draft.to)
  return (
    <PluginEditor
      plugin={plugin}
      draft={draft?.draft ?? null}
      reference={getDocumentationUrl(getBuildInfo(), 'write-plugins')}
      off={!pluginsOn()}
    />
  )
}
