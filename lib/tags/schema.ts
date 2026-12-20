import { z } from 'zod'

import { BATCH_LIMIT } from '@/lib/library/contract'
import { nameSchema } from '@/lib/library/names'

import {
  type RuleSource,
  TAG_NAME_MAX_LENGTH,
  TAG_RULE_MAX_LENGTH,
  type TagView,
  matchesTagRule,
} from './constants'

export {
  type RuleSource,
  TAG_NAME_MAX_LENGTH,
  TAG_RULE_MAX_LENGTH,
  type TagView,
  matchesTagRule,
}

export const tagNameSchema = nameSchema('tag', TAG_NAME_MAX_LENGTH)

export const tagInputSchema = z
  .strictObject({
    name: tagNameSchema,
    ruleSource: z.enum(['filename', 'ocr']).nullable().default(null),
    ruleText: z
      .string()
      .trim()
      .max(TAG_RULE_MAX_LENGTH)
      .nullable()
      .default(null),
  })
  .superRefine((input, context) => {
    if (input.ruleSource ? !input.ruleText : input.ruleText !== null) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['ruleText'],
        message: 'Choose a source and enter text for the automatic tag rule.',
      })
    }
  })

export const fileTagsInputSchema = z.strictObject({
  fileIds: z.array(z.string().min(1).max(128)).min(1).max(BATCH_LIMIT),
  tagId: z.string().min(1).max(128),
  action: z.enum(['add', 'remove']),
})

export type TagInput = z.infer<typeof tagInputSchema>
