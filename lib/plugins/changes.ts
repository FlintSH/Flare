/**
 * What a plugin changes on a file, and the sentence Flare shows for it.
 * Browser-safe: the editor's Try it uses it too.
 */
export type Expiry = { after: string; then: 'delete' | 'private' }

export interface UploadChanges {
  name?: string
  tags?: string[]
  folder?: string
  expires?: Expiry
  visibility?: 'private'
}

/** A sentence for the values, shown only to the person the run acted for. */
export function describeChanges(changes: UploadChanges): string {
  const parts: string[] = []
  if (changes.name) parts.push(`renamed to ${changes.name}`)
  if (changes.folder) parts.push(`moved to ${changes.folder}`)
  if (changes.tags?.length) parts.push(`tagged ${changes.tags.join(', ')}`)
  if (changes.expires)
    parts.push(
      `set to ${changes.expires.then === 'delete' ? 'be deleted' : 'become private'} after ${changes.expires.after}`
    )
  if (changes.visibility) parts.push('made private')
  const sentence = parts.join(', ')
  return sentence ? sentence[0].toUpperCase() + sentence.slice(1) : 'No change'
}
