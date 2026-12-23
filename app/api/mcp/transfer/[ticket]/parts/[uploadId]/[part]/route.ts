import { receivePart, uploadUrlRoute } from '@/lib/mcp/upload-url'
import { partNumberOf } from '@/lib/uploads/parts'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Store one part's bytes, sent as the request's body. */
export const PUT = uploadUrlRoute<{
  ticket: string
  uploadId: string
  part: string
}>(
  '/api/mcp/transfer/[ticket]/parts/[uploadId]/[part]',
  // One upload is one event, recorded when it finishes.
  { action: 'mcp.transfer.upload', skipSuccess: true },
  async (request, url, { uploadId, part }) => {
    await receivePart(request, url, uploadId, partNumberOf(part))
    return new Response(null, { status: 204 })
  }
)
