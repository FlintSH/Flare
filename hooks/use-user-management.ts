import {
  type Dispatch,
  type SetStateAction,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react'

import { useRouter } from 'next/navigation'

import { apiRequest } from '@/lib/client/request'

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

export interface UseUserManagementOptions {
  search?: string
  roleId?: string
  onUserDeleted?: (userId: string) => void
  onUserUpdated?: (user: User) => void
  onUserCreated?: (user: User) => void
}

/** Counts a mutation as pending while it runs, however it ends. */
async function counted<T>(
  setPending: Dispatch<SetStateAction<number>>,
  work: () => Promise<T>
): Promise<T> {
  try {
    setPending((count) => count + 1)
    return await work()
  } finally {
    setPending((count) => count - 1)
  }
}

export function useUserManagement(options: UseUserManagementOptions = {}) {
  const [users, setUsers] = useState<User[]>([])
  const [isLoading, setIsLoading] = useState(true)
  const [pendingMutations, setPendingMutations] = useState(0)
  const [currentPage, setCurrentPage] = useState(1)
  const [pagination, setPagination] = useState<PaginationData | null>(null)
  const [loadError, setLoadError] = useState(false)
  const pendingRequest = useRef<AbortController | null>(null)
  const search = options.search || ''
  const role = options.roleId || 'ALL'
  const latestQuery = useRef({ search, role })
  useEffect(() => {
    latestQuery.current = { search, role }
  }, [search, role])
  useEffect(() => () => pendingRequest.current?.abort(), [])
  const { toast } = useToast()
  const router = useRouter()

  const fetchUsers = useCallback(
    async (page: number = 1) => {
      pendingRequest.current?.abort()
      const controller = new AbortController()
      pendingRequest.current = controller
      setIsLoading(true)
      setLoadError(false)
      // An in-flight mutation can retain an older fetch callback. Refresh the
      // current query, resetting its page if the filters changed meanwhile.
      const query = latestQuery.current
      const requestedPage =
        query.search === search && query.role === role ? page : 1
      const params = new URLSearchParams({
        page: String(requestedPage),
        limit: '25',
        search: query.search,
        ...(query.role !== 'ALL' ? { roleId: query.role } : {}),
      })
      try {
        const data = await apiRequest<{
          data?: User[]
          pagination?: Omit<PaginationData, 'pages'> & { pageCount: number }
        }>(`/api/users?${params}`, {
          signal: controller.signal,
          whole: true,
        })
        if (!controller.signal.aborted) {
          setUsers(data.data || [])
          setPagination(
            data.pagination
              ? { ...data.pagination, pages: data.pagination.pageCount }
              : null
          )
          setCurrentPage(data.pagination?.page ?? requestedPage)
        }
      } catch (error) {
        if (!controller.signal.aborted) {
          setLoadError(true)
          console.error('Error fetching users:', error)
          toast({
            title: 'Error',
            description: 'Failed to fetch users',
            variant: 'destructive',
          })
        }
      }
      if (!controller.signal.aborted) setIsLoading(false)
    },
    [toast, search, role]
  )

  const createUser = useCallback(
    (formData: UserFormData) =>
      counted(setPendingMutations, async () => {
        try {
          const newUser = await apiRequest<User>('/api/users', {
            body: formData,
            fallback: 'Failed to create user',
          })

          await fetchUsers(1)

          if (options.onUserCreated) {
            options.onUserCreated(newUser)
          }

          toast({
            title: 'Success',
            description: 'User created successfully',
          })

          return newUser
        } catch (error) {
          console.error('Error creating user:', error)
          toast({
            title: 'Error',
            description:
              error instanceof Error ? error.message : 'Failed to create user',
            variant: 'destructive',
          })
          throw error
        }
      }),
    [fetchUsers, toast, options]
  )

  const updateUser = useCallback(
    (userId: string, formData: UserFormData) =>
      counted(setPendingMutations, async () => {
        try {
          const updatedUser = await apiRequest<User>('/api/users', {
            method: 'PUT',
            body: {
              ...formData,
              password: formData.password || undefined,
              ...(formData.vanityId !== undefined
                ? { vanityId: formData.vanityId?.trim() || null }
                : {}),
              id: userId,
            },
            fallback: 'Failed to update user',
          })

          await fetchUsers(currentPage)

          if (options.onUserUpdated) {
            options.onUserUpdated(updatedUser)
          }

          toast({
            title: 'Success',
            description: 'User updated successfully',
          })

          return updatedUser
        } catch (error) {
          console.error('Error updating user:', error)
          toast({
            title: 'Error',
            description:
              error instanceof Error ? error.message : 'Failed to update user',
            variant: 'destructive',
          })
          throw error
        }
      }),
    [currentPage, fetchUsers, toast, options]
  )

  const deleteUser = useCallback(
    (userId: string) =>
      counted(setPendingMutations, async () => {
        try {
          await apiRequest(`/api/users/${userId}`, {
            method: 'DELETE',
            fallback: 'Failed to delete user',
          })

          await fetchUsers(currentPage)

          if (options.onUserDeleted) {
            options.onUserDeleted(userId)
          }

          toast({
            title: 'Success',
            description: 'User deleted successfully',
          })

          router.refresh()
        } catch (error) {
          console.error('Error deleting user:', error)
          toast({
            title: 'Error',
            description:
              error instanceof Error ? error.message : 'Failed to delete user',
            variant: 'destructive',
          })
          throw error
        }
      }),
    [currentPage, fetchUsers, toast, router, options]
  )

  const removeUserAvatar = useCallback(
    (userId: string) =>
      counted(setPendingMutations, async () => {
        try {
          await apiRequest(`/api/users/${userId}/avatar`, {
            method: 'DELETE',
            fallback: 'Failed to remove avatar',
          })

          setUsers((prevUsers) =>
            prevUsers.map((user) =>
              user.id === userId ? { ...user, image: null } : user
            )
          )

          toast({
            title: 'Success',
            description: 'Avatar removed successfully',
          })
        } catch (error) {
          console.error('Error removing avatar:', error)
          toast({
            title: 'Error',
            description:
              error instanceof Error
                ? error.message
                : 'Failed to remove avatar',
            variant: 'destructive',
          })
        }
      }),
    [toast]
  )

  return {
    users,
    isLoading: isLoading || pendingMutations > 0,
    loadError,
    currentPage,
    pagination,
    fetchUsers,
    createUser,
    updateUser,
    deleteUser,
    removeUserAvatar,
  }
}
