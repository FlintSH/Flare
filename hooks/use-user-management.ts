import { useIsMutating, useMutation } from '@tanstack/react-query'

import { apiRequest } from '@/lib/client/request'
import { useRouter } from '@/lib/router/navigation'

import { useAccountRefresh } from './use-account-query'
import { usePagedQuery } from './use-paged-query'
import { useToast } from './use-toast'

export interface User {
  id: string
  name: string
  email: string
  image: string | null
  roles: import('@/lib/permissions/catalog').RoleSummary[]
  urlId: string
  vanityId: string | null
  storageUsed: number
  invitedBy?: { id: string; name: string | null } | null
  _count: {
    files: number
    shortenedUrls: number
  }
}

export interface PaginationData {
  total: number
  pages: number
  page: number
  limit: number
}

export interface UserFormData {
  name?: string
  email?: string
  password?: string
  roleIds?: string[]
  urlId?: string
  vanityId?: string | null
}

const USERS = 'users'

/** The accounts an administrator manages, a page at a time, and the changes to them. */
export function useUserManagement({
  search,
  roleId,
}: {
  search: string
  /** Only accounts with this role; empty for all of them. */
  roleId: string
}) {
  const { toast } = useToast()
  const router = useRouter()
  const refresh = useAccountRefresh(USERS)
  const list = usePagedQuery<{
    data?: User[]
    pagination?: Omit<PaginationData, 'pages'> & { pageCount: number }
  }>(USERS, '/api/users', { limit: '25', search, roleId }, { whole: true })
  const { mutateAsync } = useMutation({
    mutationKey: [USERS],
    // Offline, a change fails now instead of waiting to run later.
    networkMode: 'always',
    mutationFn: async (change: {
      path?: string
      method: 'POST' | 'PUT' | 'DELETE'
      body?: object
      done: string
      failure: string
    }) => {
      await apiRequest(`/api/users${change.path ?? ''}`, {
        method: change.method,
        body: change.body,
        fallback: 'Try again.',
      })
      await refresh()
    },
    onSuccess: (_, { done }) => toast({ title: done }),
    onError: (error, { failure }) =>
      toast({
        title: failure,
        description: error.message,
        variant: 'destructive',
      }),
  })
  const changing = useIsMutating({ mutationKey: [USERS] }) > 0

  return {
    users: list.data?.data ?? [],
    pagination: list.data?.pagination,
    isLoading: list.isFetching || changing,
    loadError: list.isError,
    retry: () => void list.refetch(),
    showPage: list.showPage,
    // Each says how it went, and rejects when it didn't.
    async createUser(body: UserFormData) {
      await mutateAsync({
        method: 'POST',
        body,
        done: 'User created',
        failure: 'Couldn’t create user',
      })
      list.showPage(1)
    },
    updateUser: (id: string, form: UserFormData) =>
      mutateAsync({
        method: 'PUT',
        body: {
          ...form,
          password: form.password || undefined,
          ...(form.vanityId !== undefined && {
            vanityId: form.vanityId?.trim() || null,
          }),
          id,
        },
        done: 'User updated',
        failure: 'Couldn’t update user',
      }),
    async deleteUser(id: string) {
      await mutateAsync({
        path: `/${id}`,
        method: 'DELETE',
        done: 'User deleted',
        failure: 'Couldn’t delete user',
      })
      router.refresh()
    },
    removeUserAvatar: (id: string) =>
      mutateAsync({
        path: `/${id}/avatar`,
        method: 'DELETE',
        done: 'Avatar removed',
        failure: 'Couldn’t remove the avatar',
      }),
  }
}
