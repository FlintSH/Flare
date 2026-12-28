import { type FormEvent, useState } from 'react'

import type { ArchiveOutputFormat } from '@/lib/archives/shared'
import { apiRequest } from '@/lib/client/request'

import { useFolders } from '@/hooks/use-folders'
import { useRequestLifetime } from '@/hooks/use-request-lifetime'

import {
  archiveDestinationView,
  isStaleArchiveProfile,
} from './archive-form-state'
import { useArchiveProfile, useProfileManager } from './archive-profile'
import {
  ARCHIVE_REQUEST_FAILED,
  archiveErrorMessage,
  archiveProfileRequest,
} from './archive-utils'

/** The folder, profile and submission state for Create and Extract. */
export function useArchiveForm<Result extends object>({
  initialFolderId,
  canUseFolders = true,
  valid,
  request,
  onBusyChange,
}: {
  initialFolderId: string | null
  canUseFolders?: boolean
  valid: boolean
  request: (folderId: string | null) => {
    path: string
    body: {
      name: string
      folderId: string | null
      fileIds?: string[]
      format?: ArchiveOutputFormat
    }
  }
  onBusyChange?: (busy: boolean) => void
}) {
  const lifetime = useRequestLifetime()
  const folderList = useFolders()
  const [folderId, setFolderId] = useState(() =>
    canUseFolders ? initialFolderId : null
  )
  const destination = archiveDestinationView(
    canUseFolders ? folderId : null,
    folderList
  )
  const [profileId, setProfileId] = useState<string | null>(null)
  const [profileRefreshKey, setProfileRefreshKey] = useState(0)
  const profile = useArchiveProfile(profileId, profileRefreshKey)
  const profiles = useProfileManager()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState<Result | null>(null)
  const canSubmit = !busy && valid && profile.ready && !destination.unavailable

  async function submit(event: FormEvent) {
    event.preventDefault()
    const { signal } = lifetime.current
    if (signal.aborted || !canSubmit) return
    setBusy(true)
    onBusyChange?.(true)
    setError('')
    try {
      const { path, body } = request(destination.folderId)
      const next = await apiRequest<Result>(path, {
        body: { ...body, ...archiveProfileRequest(profile.snapshot) },
        signal,
        fallback: ARCHIVE_REQUEST_FAILED,
      })
      if (!signal.aborted) {
        void folderList.changed()
        setResult(next)
      }
    } catch (cause) {
      if (!signal.aborted) {
        setError(archiveErrorMessage(cause))
        if (isStaleArchiveProfile(profile.selectedId, cause)) {
          setProfileRefreshKey((value) => value + 1)
        }
        void folderList.reload()
      }
    }
    if (!signal.aborted) {
      setBusy(false)
      onBusyChange?.(false)
    }
  }

  return {
    folders: folderList.folders,
    canUseFolders,
    destination,
    setFolderId,
    profile,
    setProfileId,
    profiles,
    busy,
    error,
    clearError: () => setError(''),
    result,
    canSubmit,
    submit,
  }
}
