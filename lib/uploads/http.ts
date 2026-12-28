import { filePasswordIssue } from '@/lib/files/password-policy'
import { HttpError } from '@/lib/http/errors'
import { prismaAnswers } from '@/lib/http/prisma'
import type { RouteContract } from '@/lib/http/route'
import { dataJson } from '@/lib/utils/route-helpers'

export const uploadRoutes: RouteContract = {
  invalid: (error) =>
    new HttpError(400, filePasswordIssue(error) ?? 'Invalid upload options.'),
  failure: { message: 'Upload could not be completed.' },
  audit: { joinChanges: true },
}

export const uploadProfileRoutes: RouteContract = {
  respond: dataJson,
  translate: prismaAnswers({
    P2002: new HttpError(409, 'A profile with this name already exists.'),
  }),
  invalid: (error) =>
    new HttpError(400, error.issues[0]?.message || 'Invalid profile.'),
  failure: { message: 'Could not save upload profile.' },
}
