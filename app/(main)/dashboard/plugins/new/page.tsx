import { PluginEditor } from '@/components/plugins/plugin-editor'

import { getDocumentationUrl } from '@/lib/documentation'
import { pluginsOn } from '@/lib/plugins/switch'
import { getBuildInfo } from '@/lib/releases'

import { requireDashboardPage } from '../../page-access'

/** Write a plugin: the editor with a starting example, or a file it was handed. */
export default async function NewPluginPage() {
  await requireDashboardPage('/dashboard/plugins')
  return (
    <PluginEditor
      plugin={null}
      reference={getDocumentationUrl(getBuildInfo(), 'write-plugins')}
      off={!pluginsOn()}
    />
  )
}
