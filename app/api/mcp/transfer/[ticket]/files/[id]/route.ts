import { sendSetFile } from '@/lib/mcp/download-url'
import { findTransfer } from '@/lib/mcp/transfer'
import { notFound, transferRoutes, whileOn } from '@/lib/mcp/transfer-http'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** One of the files a `create_download_url` URL was made for, whole or in ranges. */
export const GET = whileOn(
  transferRoutes('/api/mcp/transfer/[ticket]/files/[id]', {
    audit: { action: 'mcp.transfer.download' },
  })<{ params: Promise<{ ticket: string; id: string }> }>(
    async (request, { params }) => {
      const { ticket, id } = await params
      const transfer = await findTransfer(ticket, 'download-set')
      return transfer ? sendSetFile(request, transfer, id) : notFound()
    }
  )
)
