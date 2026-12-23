import { readForm } from '@/lib/http/request'
import {
  PARTS_FORM_BYTES,
  continueParts,
  uploadUrlRoute,
} from '@/lib/mcp/upload-url'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Start or continue a file that arrives in parts, or finish it. */
export const POST = uploadUrlRoute(
  '/api/mcp/transfer/[ticket]/parts',
  { action: 'mcp.transfer.upload' },
  async (request, url) =>
    continueParts(await readForm(request, { limit: PARTS_FORM_BYTES }), url)
)
