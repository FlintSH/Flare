import { fileNameSchema, renameFile } from '@/lib/files/manage'
import { requireSession } from '@/lib/http/access'
import { readJson } from '@/lib/http/request'
import { routes } from '@/lib/http/route'
import { loggers } from '@/lib/logger'

const api = routes('/api/files/[id]/name', {
  failure: { message: 'Failed to rename file' },
  logger: loggers.files,
})

export const PATCH = api(
  async (request, { params }: { params: Promise<{ id: string }> }) => {
    const { user } = await requireSession(request, 'files.update', {
      refuseApiCredentials: true,
    })
    const [{ id }, { name }] = await Promise.all([
      params,
      readJson(request, fileNameSchema),
    ])
    return renameFile(user.id, id, name)
  }
)
