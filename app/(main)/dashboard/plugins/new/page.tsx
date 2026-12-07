import { redirect } from 'next/navigation'

import { PluginEditor } from '@/components/plugins/plugin-editor'

import { getDocumentationUrl } from '@/lib/documentation'
import { draftToEdit } from '@/lib/plugins/drafts'
import { pluginsOn } from '@/lib/plugins/switch'
import { getBuildInfo } from '@/lib/releases'

import { requireDashboardPage } from '../../page-access'

/**
 * Write a plugin: the editor with a starting example, a file it was handed,
 * or a draft of a new plugin (Edit code on its review).
 */
export default async function NewPluginPage({
  searchParams,
}: {
  searchParams: Promise<{ draft?: string | string[] }>
}) {
  await requireDashboardPage('/dashboard/plugins')
  const { draft: id } = await searchParams
  const draft = typeof id === 'string' ? await draftToEdit(id, null) : null
  if (draft && !draft.ok) redirect(draft.to)
  return (
    <PluginEditor
      plugin={null}
      draft={draft?.draft ?? null}
      reference={getDocumentationUrl(getBuildInfo(), 'write-plugins')}
      off={!pluginsOn()}
    />
  )
}
