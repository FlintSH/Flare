'use client'

import { useEffect, useEffectEvent, useRef, useState } from 'react'

import type { StoredFileAccess } from '@/components/dashboard/user-list-utils'

import { RefusedRequest, apiRequest } from '@/lib/client/request'
import type { AccountFile, FileSettings } from '@/lib/files/manage'
import type { AccountShortLink, AccountShortLinkPage } from '@/lib/links/schema'

import { useToast } from '@/hooks/use-toast'
import type { PaginationData, User } from '@/hooks/use-user-management'

export interface FileFilters {
  search: string
  visibility: 'PUBLIC' | 'PRIVATE' | null
  type: string
}

interface FileResponse {
  files: AccountFile[]
  pagination: PaginationData
}

const NO_FILTERS: FileFilters = { search: '', visibility: null, type: '' }

function requestUserFiles(userId: string, page: number, filters: FileFilters) {
  const params = new URLSearchParams({
    page: page.toString(),
    limit: '10',
  })

  if (filters.search) {
    params.set('search', filters.search)
  }
  if (filters.visibility) {
    params.set('visibility', filters.visibility)
  }
  if (filters.type) {
    params.set('type', filters.type)
  }

  return apiRequest<FileResponse>(`/api/users/${userId}/files?${params}`)
}

function requestUserUrls(userId: string, page: number, search: string) {
  const params = new URLSearchParams({
    page: page.toString(),
    limit: '10',
  })

  if (search) {
    params.set('search', search)
  }

  return apiRequest<AccountShortLinkPage>(`/api/users/${userId}/urls?${params}`)
}

const failureMessage = (error: unknown, fallback: string) =>
  error instanceof RefusedRequest ? error.message : fallback

/** One user's files, as a moderator browses them: filtered and paged. */
export function useUserFiles(user: User | null) {
  const { toast } = useToast()
  const request = useRef(0)
  const [loading, setLoading] = useState(false)
  const [files, setFiles] = useState<AccountFile[]>([])
  const [filters, setFilters] = useState<FileFilters>(NO_FILTERS)
  const [page, setPage] = useState(1)
  const [pagination, setPagination] = useState<PaginationData | null>(null)
  // Files whose thumbnail didn't load show their icon instead.
  const [failedPreviews, setFailedPreviews] = useState<ReadonlySet<string>>(
    () => new Set()
  )

  const fetchPage = (userId: string, nextPage: number) => {
    const requestId = ++request.current
    const current = () => requestId === request.current
    setLoading(true)
    void requestUserFiles(userId, nextPage, filters)
      .then((data) => {
        if (!current()) return
        setFiles(data.files)
        setPagination(data.pagination)
        // A page past the end comes back as the last page.
        setPage(data.pagination.page)
      })
      .catch((error: unknown) => {
        if (!current()) return
        console.error('Error fetching user files:', error)
        toast({
          title: 'Couldn’t load their files',
          variant: 'destructive',
        })
      })
      .finally(() => {
        if (current()) setLoading(false)
      })
  }

  const fetchFirstPage = useEffectEvent((userId: string) =>
    fetchPage(userId, 1)
  )
  useEffect(() => {
    if (!user) return
    const timer = setTimeout(() => fetchFirstPage(user.id), 300)
    return () => clearTimeout(timer)
  }, [filters, user])

  return {
    loading,
    files,
    filters,
    page,
    pagination,
    failedPreviews,
    /** Opening the list again starts it afresh. */
    reset() {
      // Retries previews that failed, as when frames were busy or storage
      // was briefly unreachable.
      setFailedPreviews(new Set())
      request.current++
      setFiles([])
      setPagination(null)
      setLoading(true)
      setFilters(NO_FILTERS)
    },
    /** A request still on its way no longer answers. */
    cancel() {
      request.current++
    },
    filter(change: Partial<FileFilters>) {
      setFilters({ ...filters, ...change })
    },
    previewFailed(fileId: string) {
      setFailedPreviews((failed) => new Set(failed).add(fileId))
    },
    showPage(nextPage: number) {
      if (user) fetchPage(user.id, nextPage)
    },
    async remove(fileId: string) {
      if (!user) return

      try {
        await apiRequest(`/api/users/${user.id}/files/${fileId}`, {
          method: 'DELETE',
          fallback: 'Please try again.',
        })

        toast({ title: 'File deleted' })

        fetchPage(user.id, files.length === 1 ? Math.max(1, page - 1) : page)
      } catch (error) {
        console.error('Error deleting file:', error)
        toast({
          title: 'Couldn’t delete the file',
          description: failureMessage(error, 'Please try again.'),
          variant: 'destructive',
        })
      }
    },
    /**
     * Saves one change to a file and says `done` once it has. Answers with
     * the file's access as stored then, or nothing when it didn't save.
     */
    async update(
      fileId: string,
      changes: FileSettings,
      done: string
    ): Promise<StoredFileAccess | undefined> {
      if (!user) return

      try {
        const updated = await apiRequest<StoredFileAccess>(
          `/api/users/${user.id}/files/${fileId}`,
          {
            method: 'PATCH',
            body: changes,
            fallback: 'Please try again.',
          }
        )

        toast({ title: done })

        fetchPage(user.id, page)
        return {
          visibility: updated.visibility,
          hasPassword: updated.hasPassword,
        }
      } catch (error) {
        console.error('Error updating file settings:', error)
        toast({
          title: 'That didn’t save',
          description: failureMessage(error, 'Please try again.'),
          variant: 'destructive',
        })
      }
    },
  }
}

/** One user's short links, searched and paged. */
export function useUserUrls(user: User | null) {
  const { toast } = useToast()
  const request = useRef(0)
  const [loading, setLoading] = useState(false)
  const [urls, setUrls] = useState<AccountShortLink[]>([])
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const [pagination, setPagination] = useState<PaginationData | null>(null)

  const fetchPage = (userId: string, nextPage: number) => {
    const requestId = ++request.current
    const current = () => requestId === request.current
    setLoading(true)
    void requestUserUrls(userId, nextPage, search)
      .then((data) => {
        if (!current()) return
        setUrls(data.urls)
        setPagination(data.pagination)
        setPage(data.pagination.page)
      })
      .catch((error: unknown) => {
        if (!current()) return
        console.error('Error fetching user URLs:', error)
        toast({
          title: 'Couldn’t load their links',
          variant: 'destructive',
        })
      })
      .finally(() => {
        if (current()) setLoading(false)
      })
  }

  const fetchFirstPage = useEffectEvent((userId: string) =>
    fetchPage(userId, 1)
  )
  useEffect(() => {
    if (!user) return
    const timer = setTimeout(() => fetchFirstPage(user.id), 300)
    return () => clearTimeout(timer)
  }, [search, user])

  return {
    loading,
    urls,
    search,
    page,
    pagination,
    /** Opening the list again starts it afresh. */
    reset() {
      request.current++
      setUrls([])
      setPagination(null)
      setLoading(true)
      setSearch('')
    },
    /** A request still on its way no longer answers. */
    cancel() {
      request.current++
    },
    setSearch,
    showPage(nextPage: number) {
      if (user) fetchPage(user.id, nextPage)
    },
    async remove(urlId: string) {
      if (!user) return

      try {
        await apiRequest(`/api/users/${user.id}/urls/${urlId}`, {
          method: 'DELETE',
          fallback: 'Please try again.',
        })

        toast({ title: 'Link deleted' })

        fetchPage(user.id, urls.length === 1 ? Math.max(1, page - 1) : page)
      } catch (error) {
        console.error('Error deleting URL:', error)
        toast({
          title: 'Couldn’t delete the link',
          description: failureMessage(error, 'Please try again.'),
          variant: 'destructive',
        })
      }
    },
  }
}

export type UserFiles = ReturnType<typeof useUserFiles>
export type UserUrls = ReturnType<typeof useUserUrls>
