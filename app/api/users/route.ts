import { UserResponse, UserSchema, UserUpdateSchema } from '@/types/dto/user'

import { assertPermission } from '@/lib/http/access'
import { HttpError } from '@/lib/http/errors'
import { parseInput, readJson } from '@/lib/http/request'
import { paginatedResponse } from '@/lib/http/response'
import { ADMIN_PERMISSIONS } from '@/lib/permissions/admin-actions'
import {
  createUser,
  listUsers,
  updateUser,
  userListQuery,
  userUpdatePermission,
} from '@/lib/users/admin'
import { sessionRoutes } from '@/lib/utils/route-helpers'

const api = sessionRoutes('/api/users', { envelope: 'api' })

export const GET = api(
  async ({ request }) => {
    const { data, pagination } = await listUsers(
      userListQuery(new URL(request.url).searchParams)
    )
    return paginatedResponse<UserResponse[]>(data, pagination)
  },
  { permission: ADMIN_PERMISSIONS.listUsers }
)

export const POST = api(
  ({ user: actor, body }): Promise<UserResponse> => createUser(actor.id, body),
  { permission: ADMIN_PERMISSIONS.createUser, schema: UserSchema }
)

export const PUT = api(
  async ({ request, user: actor }): Promise<UserResponse> => {
    const json = await readJson(request)
    if (!json || typeof json !== 'object' || Array.isArray(json))
      throw new HttpError(400, 'Provide a JSON object')
    assertPermission(actor, userUpdatePermission(Object.keys(json)))

    const body = parseInput(UserUpdateSchema, json)
    if (!body.id) throw new HttpError(400, 'User ID is required')
    return updateUser(actor.id, { ...body, id: body.id })
  }
)
