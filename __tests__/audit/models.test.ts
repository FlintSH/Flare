import { describe, expect, it } from 'vitest'

import { auditedModels } from '@/lib/audit/models'
import { sanitizeAuditDetails } from '@/lib/audit/sanitize'

const audited = Object.values(auditedModels).flatMap((model) =>
  model ? [model] : []
)

describe('the audited model map', () => {
  it('keeps every snapshot field in recorded details', () => {
    for (const { fields } of audited) {
      const snapshot = Object.fromEntries(fields.map((field) => [field, 1]))
      expect(
        sanitizeAuditDetails({ before: snapshot, after: snapshot })
      ).toEqual({ before: snapshot, after: snapshot })
    }
  })

  it.each(['WebhookDelivery', 'MailOutbox'] as const)(
    'treats a %s write that records a failure, but not a cancellation, as failed',
    (model) => {
      const failed = auditedModels[model]!.failed!
      expect(failed({ status: 'failed' })).toBe(true)
      expect(failed({ status: 'pending', lastError: 'Timed out' })).toBe(true)
      expect(failed({ status: 'cancelled', lastError: 'Disabled' })).toBe(false)
      expect(failed({ status: 'sent', lastError: '' })).toBe(false)
    }
  )
})
