import type { TagView } from '@/lib/tags/constants'

/** What a tag's rule looks in: the file's name, or the text read from it. */
export type RuleSource = 'filename' | 'ocr'

/**
 * What applying a rule did. A tag that is new was never taken off a file, so
 * it has no removals to mention.
 */
export function ruleAppliedToast(count: number, created = false) {
  return {
    title: 'Rule applied',
    description: `${count} ${count === 1 ? 'file tagged' : 'files tagged'}.${created ? '' : ' Tags you removed were left alone.'}`,
  }
}

/**
 * Whether saving this draft gives the tag a rule it didn't have: a new rule,
 * or one that matches something else than before. Only that is worth offering
 * to the files already uploaded.
 */
export function savesNewRule(
  existing: Pick<TagView, 'ruleSource' | 'ruleText'> | null,
  draft: { automatic: boolean; source: RuleSource; phrase: string }
) {
  if (!draft.automatic) return false
  if (!existing) return true
  return (
    draft.source !== existing.ruleSource ||
    draft.phrase.trim() !== existing.ruleText
  )
}

/**
 * What the confirm asks before a tag is deleted. Its rule goes with it, and
 * is only mentioned when it has one.
 */
export function deleteTagQuestion(
  tag: Pick<TagView, 'name' | 'ruleSource'>,
  deleting = false
) {
  return `Delete “${tag.name}”${tag.ruleSource ? ' and its rule' : ''}?${deleting ? '' : ' Files with this tag aren’t deleted.'}`
}

/** Under “Apply rule to existing files?”, right after a rule is saved. */
export function ruleOfferLine(tag: Pick<TagView, 'name'>) {
  return `Files you already have that match get “${tag.name}” too.`
}
