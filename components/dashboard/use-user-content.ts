import { useState } from 'react'

import type { StoredFileAccess } from '@/components/dashboard/user-list-utils'

import { RefusedRequest, apiRequest } from '@/lib/client/request'
import type { AccountFile, FileSettings } from '@/lib/files/manage'
import type { AccountShortLinkPage } from '@/lib/links/schema'

import { useAccountRefresh } from '@/hooks/use-account-query'
import { useDebounced } from '@/hooks/use-debounced'
import { usePagedQuery } from '@/hooks/use-paged-query'
import { useToast } from '@/hooks/use-toast'
import type { PaginationData } from '@/hooks/use-user-management'

/** One user's files or short links, as a moderator pages through them. */
function useUserContent<T extends { pagination: PaginationData }>(
  userId: string,
  kind: 'files' | 'urls',
  search: string,
  filters: Record<string, string> = {}
) {
  const { toast } = useToast()
  const settled = useDebounced(search, 300)
  const list = usePagedQuery<T>(
    `user-${kind}`,
    `/api/users/${userId}/${kind}`,
    {
      limit: '10',
      search: settled,
      ...filters,
    }
  )
  const refresh = useAccountRefresh(`user-${kind}`)
  return {
    page: list.isError ? undefined : list.data,
    loading: list.isPending || list.isPlaceholderData || settled !== search,
    failed: list.isError,
    retry: () => void list.refetch(),
    showPage: list.showPage,
    /** Changes one of them, and says how that went. */
    async change<R>(
      id: string,
      request: { method: 'DELETE' | 'PATCH'; body?: FileSettings },
      done: string,
      failure: string
    ): Promise<R | undefined> {
      try {
        const saved = await apiRequest<R>(
          `/api/users/${userId}/${kind}/${id}`,
          { ...request, fallback: 'Try again.' }
        )
        toast({ title: done })
        void refresh()
        return saved
      } catch (error) {
        console.error(failure, error)
        toast({
          title: failure,
          description:
            error instanceof RefusedRequest ? error.message : 'Try again.',
          variant: 'destructive',
        })
      }
    },
  }
}

export interface FileFilters {
  search: string
  visibility: 'PUBLIC' | 'PRIVATE' | ''
  type: string
}

/** One user's files, filtered and paged. */
export function useUserFiles(userId: string) {
  const [filters, setFilters] = useState<FileFilters>({
    search: '',
    visibility: '',
    type: '',
  })
  const { change, ...list } = useUserContent<{
    files: AccountFile[]
    pagination: PaginationData
  }>(userId, 'files', filters.search, {
    visibility: filters.visibility,
    type: filters.type,
  })
  return {
    ...list,
    filters,
    filter: (next: Partial<FileFilters>) => setFilters({ ...filters, ...next }),
    remove: (fileId: string) =>
      change(
        fileId,
        { method: 'DELETE' },
        'File deleted',
        'Couldn’t delete the file'
      ),
    /** Saves one change; answers with the file's access as stored then. */
    update: (fileId: string, changes: FileSettings, done: string) =>
      change<StoredFileAccess>(
        fileId,
        { method: 'PATCH', body: changes },
        done,
        'Couldn’t update the file'
      ),
  }
}

/** One user's short links, searched and paged. */
export function useUserUrls(userId: string) {
  const [search, setSearch] = useState('')
  const { change, ...list } = useUserContent<AccountShortLinkPage>(
    userId,
    'urls',
    search
  )
  return {
    ...list,
    search,
    setSearch,
    remove: (urlId: string) =>
      change(
        urlId,
        { method: 'DELETE' },
        'Link deleted',
        'Couldn’t delete the link'
      ),
  }
}

export type UserFiles = ReturnType<typeof useUserFiles>
export type UserUrls = ReturnType<typeof useUserUrls>
