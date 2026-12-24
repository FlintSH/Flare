'use client'

import { useEffect } from 'react'

import { useQueryClient } from '@tanstack/react-query'

import { libraryChanged } from '@/lib/library/changes'
import { useRouter } from '@/lib/router/navigation'
import { uploadTray } from '@/lib/uploads/tray'

import { usePermissions } from '@/hooks/use-permissions'

/**
 * Keeps every page in step with the tab's upload list, which goes on while
 * someone browses: the library refreshes as files arrive, browser offline and
 * online transitions pause and resume transfers cleanly, and closing the tab
 * mid-upload asks first.
 */
export function UploadTraySync() {
  const router = useRouter()
  const client = useQueryClient()
  const { user } = usePermissions()

  // The list belongs to whoever is signed in.
  const account = user?.id
  useEffect(() => {
    if (account) uploadTray().claim(account)
  }, [account])

  useEffect(() => {
    const leaving = (event: BeforeUnloadEvent) => {
      if (uploadTray().busy()) event.preventDefault()
    }
    const wentOffline = () => uploadTray().setOffline(true)
    const cameOnline = () => uploadTray().setOffline(false)
    window.addEventListener('beforeunload', leaving)
    window.addEventListener('offline', wentOffline)
    window.addEventListener('online', cameOnline)
    return () => {
      window.removeEventListener('beforeunload', leaving)
      window.removeEventListener('offline', wentOffline)
      window.removeEventListener('online', cameOnline)
    }
  }, [])

  useEffect(
    () =>
      uploadTray().onSettled(() => {
        void libraryChanged(client)
        router.refresh()
      }),
    [client, router]
  )
  return null
}
