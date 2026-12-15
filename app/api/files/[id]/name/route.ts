import { z } from 'zod'

import { setAuditTarget } from '@/lib/audit'
import { prisma } from '@/lib/database/prisma'
import { fileExtension } from '@/lib/files/name'
import { requireSession } from '@/lib/http/access'
import { HttpError } from '@/lib/http/errors'
import { readJson } from '@/lib/http/request'
import { routes } from '@/lib/http/route'
import { loggers } from '@/lib/logger'

const schema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1, 'Enter a file name.')
      .max(255, 'Use 255 characters or fewer.')
      .refine(
        (name) =>
          !/[\\/\p{Cc}\p{Cs}\u202a-\u202e\u2066-\u2069]/u.test(name) &&
          !name.endsWith('.'),
        'Remove slashes, control characters and trailing periods.'
      ),
  })
  .strict()

const api = routes('/api/files/[id]/name', {
  failure: { message: 'Failed to rename file' },
  logger: loggers.files,
})

export const PATCH = api(
  async (request, { params }: { params: Promise<{ id: string }> }) => {
    const { user } = await requireSession(request, 'files.update', {
      refuseApiCredentials: true,
    })
    const { id } = await params
    const { name } = await readJson(request, schema)
    const where = { id, userId: user.id }
    const file = await prisma.file.findUnique({ where, select: { name: true } })
    if (!file) throw new HttpError(404, 'File not found')
    if (fileExtension(file.name) !== fileExtension(name))
      throw new HttpError(400, 'Keep the original file extension.')
    const result = await prisma.file.updateMany({ where, data: { name } })
    if (!result.count) throw new HttpError(404, 'File not found')
    setAuditTarget({ type: 'file', id, name })
    return { id, name }
  }
)
