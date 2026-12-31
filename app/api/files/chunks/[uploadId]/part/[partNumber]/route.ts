import { requireAccount } from '@/lib/http/access'
import { preflight } from '@/lib/http/cors'
import { routes } from '@/lib/http/route'
import { partUploadUrl } from '@/lib/uploads/chunks'
import { MAX_UPLOAD_PARTS } from '@/lib/uploads/defaults'
import { uploadRoutes } from '@/lib/uploads/http'
import { UploadError } from '@/lib/uploads/options'
import { receiveUploadPart } from '@/lib/uploads/receive-part'

type Context = { params: Promise<{ uploadId: string; partNumber: string }> }
function validPart(value: string) {
  const part = Number(value)
  if (!Number.isInteger(part) || part < 1 || part > MAX_UPLOAD_PARTS)
    throw new UploadError('Invalid part number.')
  return part
}

const api = routes(
  '/api/files/chunks/[uploadId]/part/[partNumber]',
  uploadRoutes
)

export const GET = api(async (request, { params }: Context) => {
  const user = await requireAccount(request)
  const { uploadId, partNumber } = await params
  const part = validPart(partNumber)
  const url = await partUploadUrl(user, uploadId, part)
  return { data: { url } }
})

export const PUT = api(async (request, { params }: Context) => {
  // Before any check of the body: a signed-out request gets 401.
  const user = await requireAccount(request)
  const { uploadId, partNumber } = await params
  const part = validPart(partNumber)
  const { etag } = await receiveUploadPart(request, user, uploadId, part)
  return { data: { etag } }
})

export const OPTIONS = preflight('token')
