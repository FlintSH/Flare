import { ToastAction } from '@/components/ui/toast'
import { UPLOAD_PROFILES } from '@/components/upload-profiles/profile-picker'

import {
  DEFAULT_USE,
  type SavedProfiles,
  saveDefaultUploadSettings,
} from '@/lib/client/upload-settings'
import { useRouter } from '@/lib/router/navigation'
import type { UploadSettingsOptions } from '@/lib/uploads/choices'

import { useAccountRefresh } from '@/hooks/use-account-query'
import { useToast } from '@/hooks/use-toast'

/** Whether this tab is saving the Default, or undoing that. */
const saving = { now: false }

/**
 * Saving settings as the Default: every chip on Upload or Paste, or a
 * profile's settings. The notice of each save can undo it.
 */
export function useSaveDefaults() {
  const router = useRouter()
  const { toast } = useToast()
  const refreshProfiles = useAccountRefresh(UPLOAD_PROFILES)

  const settle = async () => {
    await refreshProfiles()
    router.refresh()
  }
  const failureNotice = (title: string, failure: unknown) => ({
    title,
    description: failure instanceof Error ? failure.message : undefined,
    variant: 'destructive' as const,
  })
  const busyNotice = () =>
    toast({
      title: 'One moment',
      description: 'The last change is still saving.',
    })

  /** Puts back what was there before. A failed Undo is offered again. */
  const undoAction = (restore: () => Promise<unknown>, label = 'Undo') => (
    <ToastAction
      altText="Undo the new default"
      onClick={() => {
        if (saving.now) return busyNotice()
        saving.now = true
        void restore()
          .then(
            () => {
              toast({ title: 'Undone' })
              void settle()
            },
            (failure) =>
              toast({
                ...failureNotice('Couldn’t undo', failure),
                action: undoAction(restore, 'Try again'),
              })
          )
          .finally(() => {
            saving.now = false
          })
      }}
    >
      {label}
    </ToastAction>
  )

  return {
    /** Shows a change to the profiles everywhere: the list, then the page. */
    settle,
    /**
     * Saves these settings as the Default; `done` clears the chips' choices.
     * The notice is "Default saved" with what the Default is for, then
     * `note` (what was left out, if anything was); a `title` replaces both.
     * Answers whether it saved.
     */
    async saveDefault(
      list: SavedProfiles,
      options: UploadSettingsOptions,
      done: () => void,
      { title, note }: { title?: string; note?: string } = {}
    ) {
      // One at a time: what a save replaces, and its Undo restores, must be
      // what the one before left.
      if (saving.now) {
        busyNotice()
        return false
      }
      saving.now = true
      let saved = false
      try {
        const { undo } = await saveDefaultUploadSettings(list, options)
        saved = true
        done()
        await settle()
        toast({
          title: title ?? 'Default saved',
          description: title
            ? undefined
            : [DEFAULT_USE, note].filter(Boolean).join(' '),
          action: undoAction(undo),
        })
      } catch (failure) {
        toast(failureNotice('Couldn’t save the default', failure))
      }
      saving.now = false
      return saved
    },
  }
}
