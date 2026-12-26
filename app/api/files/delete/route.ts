import { deleteFiles } from '@/lib/files/manage'
import { requireSession } from '@/lib/http/access'
import { readJson } from '@/lib/http/request'
import { apiResponse } from '@/lib/http/response'
import { routes } from '@/lib/http/route'
import { fileTagsInputSchema } from '@/lib/tags/schema'

const api = routes('/api/files/delete', {
  envelope: 'api',
  failure: { message: 'Failed to delete files' },
})

const inputSchema = fileTagsInputSchema.pick({ fileIds: true })

export const POST = api(async (request) => {
  const { user } = await requireSession(request, 'files.delete')
  const { fileIds } = await readJson(request, inputSchema)
  return apiResponse({ deleted: await deleteFiles(user.id, fileIds) })
})
