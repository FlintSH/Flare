import { NextResponse } from 'next/server'

import { requireSession } from '@/lib/http/access'
import { readJson } from '@/lib/http/request'
import { routes } from '@/lib/http/route'
import { ADMIN_PERMISSIONS } from '@/lib/permissions/admin-actions'
import { saveDraft } from '@/lib/plugins/drafts'
import { SOURCE_BODY_LIMIT, draftInput } from '@/lib/plugins/requests'

const api = routes('/api/plugins/drafts', {
  failure: { message: 'Failed to save the draft' },
})

/**
 * Save draft, from the editor: keeps the source for review under Waiting
 * for review, replacing your earlier draft of the same plugin. Flare runs
 * its tests in the dry-run host first. A source Flare can't read answers
 * `{ ok: false, problems }`.
 */
export const POST = api(async (request) => {
  const { user } = await requireSession(
    request,
    ADMIN_PERMISSIONS.managePlugins
  )
  const input = await readJson(request, draftInput, {
    limit: SOURCE_BODY_LIMIT,
  })
  const saved = await saveDraft(user.id, { ...input, via: null })
  return NextResponse.json(saved, { status: saved.ok ? 201 : 200 })
})
