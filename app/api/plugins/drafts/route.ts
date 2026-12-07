import { NextResponse } from 'next/server'

import { requireSession } from '@/lib/http/access'
import { readJson } from '@/lib/http/request'
import { routes } from '@/lib/http/route'
import { ADMIN_PERMISSIONS } from '@/lib/permissions/admin-actions'
import { hasPermission } from '@/lib/permissions/catalog'
import { saveDraft } from '@/lib/plugins/drafts'
import { SOURCE_BODY_LIMIT, draftInput } from '@/lib/plugins/requests'
import {
  SUGGESTION_BODY_LIMIT,
  spendOnSuggestion,
  suggestionSends,
} from '@/lib/plugins/suggestion-limits'

const api = routes('/api/plugins/drafts', {
  failure: { message: 'Failed to save the draft' },
})

/**
 * Save draft, from the editor: keeps the source for review under Waiting
 * for review, replacing your earlier draft of the same plugin. Flare runs
 * its tests in the dry-run host first. A source Flare can't read answers
 * `{ ok: false, problems }`. From someone who suggests plugins it's a
 * suggestion: nothing of it runs until an administrator asks, and what
 * they send comes out of a budget for each minute (`spendOnSuggestion`).
 */
export const POST = api(async (request) => {
  const { user } = await requireSession(request, ADMIN_PERMISSIONS.writePlugins)
  const suggestion = !hasPermission(user, 'plugins.manage')
  const input = await readJson(request, draftInput, {
    limit: suggestion ? SUGGESTION_BODY_LIMIT : SOURCE_BODY_LIMIT,
  })
  if (suggestion) {
    const limited = await spendOnSuggestion(
      user.id,
      suggestionSends,
      input.source
    )
    if (limited) return limited
  }
  const saved = await saveDraft(user.id, { ...input, via: null, suggestion })
  return NextResponse.json(saved, { status: saved.ok ? 201 : 200 })
})
