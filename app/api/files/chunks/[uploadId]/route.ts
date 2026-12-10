import { requireAccount } from '@/lib/http/access'
import { preflight } from '@/lib/http/cors'
import { routes } from '@/lib/http/route'
import { abandonChunkUpload, getChunkUploadStatus } from '@/lib/uploads/chunks'
import { uploadRoutes } from '@/lib/uploads/http'

type Context = { params: Promise<{ uploadId: string }> }

const api = routes('/api/files/chunks/[uploadId]', uploadRoutes)

/** Reports the session's state and uploaded parts so clients can resume. */
export const GET = api(async (request, { params }: Context) => {
  const user = await requireAccount(request)
  const { uploadId } = await params
  return { data: await getChunkUploadStatus(user, uploadId) }
})

/** Cancels a chunked upload that hasn't been completed, freeing its parts. */
export const DELETE = api(async (request, { params }: Context) => {
  const user = await requireAccount(request)
  const { uploadId } = await params
  await abandonChunkUpload(user, uploadId)
  return { data: { cancelled: true } }
})

export const OPTIONS = preflight('token')
