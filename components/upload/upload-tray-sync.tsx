'use client'

import { useEffect } from 'react'

import { useQueryClient } from '@tanstack/react-query'

import { ToastAction } from '@/components/ui/toast'

import { libraryChanged } from '@/lib/library/changes'
import { allows } from '@/lib/permissions/actions'
import { usePathname, useRouter } from '@/lib/router/navigation'
import {
  setUploadActivityControls,
  uploadDockState,
} from '@/lib/uploads/activity'
import { uploadTray } from '@/lib/uploads/tray'

import { usePermissions } from '@/hooks/use-permissions'
import { toast } from '@/hooks/use-toast'
import { notifyUploaded } from '@/hooks/use-upload-queue'

const UPLOAD_PATH = '/dashboard/upload'

const sentence = (text: string) => (/[.!?]$/.test(text) ? text : `${text}.`)

/**
 * Keeps every page in step with the tab's upload list, which goes on while
 * someone browses: the library refreshes as files arrive, browser offline and
 * online transitions pause and resume transfers cleanly, someone away from
 * Upload hears how a batch went, and closing the tab mid-upload asks first.
 */
export function UploadTraySync() {
  const router = useRouter()
  const client = useQueryClient()
  const pathname = usePathname()
  const { user } = usePermissions()
  const away = pathname !== UPLOAD_PATH
  const canManage = allows(user, 'viewFiles')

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
    setUploadActivityControls({
      pause: () => uploadTray().pauseAll(),
      resume: () => uploadTray().resumeAll(),
    })
    window.addEventListener('beforeunload', leaving)
    window.addEventListener('offline', wentOffline)
    window.addEventListener('online', cameOnline)
    return () => {
      setUploadActivityControls(null)
      window.removeEventListener('beforeunload', leaving)
      window.removeEventListener('offline', wentOffline)
      window.removeEventListener('online', cameOnline)
    }
  }, [])

  useEffect(
    () =>
      uploadTray().onSettled(({ uploaded, failure }) => {
        if (uploaded.length) {
          void libraryChanged(client)
          router.refresh()
        }
        if (!away) return
        // When the corner upload dock is mounted on this dashboard page, it
        // displays the finished files, links, folder shortcut, and retry controls.
        if (uploadDockState.isMounted()) return
        if (failure)
          toast({
            variant: 'destructive',
            title: `Couldn’t upload ${failure.name}`,
            description: [
              sentence(failure.reason),
              // The links of the rest are on Upload.
              uploaded.length
                ? `${uploaded.length.toLocaleString('en-US')} other ${uploaded.length === 1 ? 'file' : 'files'} uploaded.`
                : null,
            ]
              .filter(Boolean)
              .join(' '),
            action: (
              <ToastAction
                altText="Open Upload to retry"
                onClick={() => router.push(UPLOAD_PATH)}
              >
                Open Upload
              </ToastAction>
            ),
          })
        else notifyUploaded(uploaded, canManage)
      }),
    [client, router, away, canManage]
  )
  return null
}
