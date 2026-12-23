import { requireAccount } from '@/lib/http/access'
import { preflight } from '@/lib/http/cors'
import { routes } from '@/lib/http/route'
import {
  getUploadStorage,
  requireUploadMetadata,
  touchUploadSession,
} from '@/lib/uploads/chunks'
import { uploadRoutes } from '@/lib/uploads/http'
import { partNumberOf, receiveUploadPart } from '@/lib/uploads/parts'

type Context = { params: Promise<{ uploadId: string; partNumber: string }> }

const api = routes(
  '/api/files/chunks/[uploadId]/part/[partNumber]',
  uploadRoutes
)

export const GET = api(async (request, { params }: Context) => {
  const user = await requireAccount(request)
  const { uploadId, partNumber } = await params
  const part = partNumberOf(partNumber)
  const metadata = await requireUploadMetadata(user, uploadId)
  const storage = await getUploadStorage(metadata)
  const url = await storage.getPresignedPartUploadUrl(
    metadata.fileKey,
    metadata.s3UploadId,
    part
  )
  await touchUploadSession(user, uploadId)
  return { data: { url } }
})

export const PUT = api(async (request, { params }: Context) => {
  // react-doctor-disable-next-line react-doctor/async-defer-await -- an unauthenticated request must get 401 before any body check
  const user = await requireAccount(request)
  const { uploadId, partNumber } = await params
  return {
    data: await receiveUploadPart(
      request,
      user,
      uploadId,
      partNumberOf(partNumber)
    ),
  }
})

export const OPTIONS = preflight('token')
