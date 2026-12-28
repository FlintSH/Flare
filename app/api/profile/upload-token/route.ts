import { prisma } from '@/lib/database/prisma'
import { HttpError } from '@/lib/http/errors'
import { generalLimiter, rateLimit } from '@/lib/security/rate-limit'
import { newUploadToken } from '@/lib/users/credentials'
import { accountRoutes } from '@/lib/utils/route-helpers'

const api = accountRoutes('/api/profile/upload-token')

export const GET = api(async ({ user }) => {
  const userData = await prisma.user.findUnique({
    where: { id: user.id },
    select: { uploadToken: true },
  })
  if (!userData) throw new HttpError(404, 'User not found')
  return { uploadToken: userData.uploadToken }
})

export const POST = api(
  ({ user }) =>
    prisma.user.update({
      where: { id: user.id },
      data: { uploadToken: newUploadToken() },
      select: { uploadToken: true },
    }),
  { before: (request) => rateLimit(request, generalLimiter) }
)
