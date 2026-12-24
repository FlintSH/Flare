import type { RuleSource, TagView } from '@/lib/tags/constants'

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

/** Whether saving this draft gives the tag a new rule, or a changed one. */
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
