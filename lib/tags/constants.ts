/**
 * Tag constants, types and pure helpers, apart from the Zod schemas in
 * `schema.ts`, so client routes don't bundle the validator.
 */

export const TAG_NAME_MAX_LENGTH = 40
export const TAG_RULE_MAX_LENGTH = 200

export type RuleSource = 'filename' | 'ocr'

/** A tag as the API lists it. */
export interface TagView {
  id: string
  name: string
  ruleSource: RuleSource | null
  ruleText: string | null
  fileCount: number
}

/** Literal substring matching: punctuation, SQL wildcards and regex are text. */
export function matchesTagRule(text: string | null, phrase: string): boolean {
  return Boolean(phrase && text?.toLowerCase().includes(phrase.toLowerCase()))
}
