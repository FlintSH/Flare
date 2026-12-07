/** Pages about plugins that both the server and the browser link to. Browser-safe. */

/** A draft's review, where a person installs or applies it. */
export const draftPage = (id: string) =>
  `/dashboard/plugins/install?draft=${encodeURIComponent(id)}`

/** Edit code on a draft: the editor of the plugin it changes, or a new one's. */
export const editDraftPage = (id: string, pluginId: string | null) =>
  `/dashboard/plugins/${pluginId ? `${encodeURIComponent(pluginId)}/edit` : 'new'}?draft=${encodeURIComponent(id)}`

/** The draft the editor's code started from, as a request names it. */
export interface Replaces {
  id: string
  sourceHash: string
}
