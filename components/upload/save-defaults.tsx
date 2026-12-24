'use client'

import type { ExpiryAction } from '@/types/events'

import { ToastAction } from '@/components/ui/toast'
import { UPLOAD_PROFILES } from '@/components/upload-profiles/profile-picker'

import { defaultsWritten, updateProfile } from '@/lib/client/profile'
import { RefusedRequest } from '@/lib/client/request'
import {
  type SavedProfiles,
  saveDefaultUploadSettings,
} from '@/lib/client/upload-settings'
import { useRouter } from '@/lib/router/navigation'
import type { UploadSettingsOptions } from '@/lib/uploads/choices'
import type { UploadProfileOptions } from '@/lib/uploads/schema'

import { useAccountRefresh } from '@/hooks/use-account-query'
import { useToast } from '@/hooks/use-toast'

type Expiration = Required<UploadProfileOptions>['expiration']

/** Saves in progress in this tab, one per default. */
const saving = { expiry: false, profile: false }

/** Said under "Default saved": what the Default is for. */
const DEFAULT_USE =
  'Uploads, pastes and tools without their own settings use it.'

/**
 * Saving settings as the default: every chip on Upload or Paste, or a
 * profile's settings, into the Default, or, for a role without upload
 * profiles, the expiry into the account's own. Each save can be undone from
 * its notice, which restores what was there before.
 */
export function useSaveDefaults() {
  const router = useRouter()
  const { toast } = useToast()
  const refreshProfiles = useAccountRefresh(UPLOAD_PROFILES)

  const settle = async () => {
    await refreshProfiles()
    router.refresh()
  }
  const failed = (failure: unknown, title: string) =>
    toast({
      title,
      description: failure instanceof Error ? failure.message : undefined,
      variant: 'destructive',
    })

  const writeExpiry = (expiration: Expiration, action: ExpiryAction) =>
    updateProfile(
      {
        defaultFileExpiration: expiration,
        defaultFileExpirationAction: action,
      },
      'Try again.'
    )

  const busyNotice = () =>
    toast({
      title: 'One moment',
      description: 'The last change is still saving.',
    })
  const changedSince = () =>
    toast({
      title: 'Nothing undone',
      description: 'Your default changed again since then.',
    })

  /**
   * Undo for a saved default: restores what was there, once, and only while
   * no other write to it started since `saved`. A failed Undo says so and
   * can be tried again from that notice.
   */
  const undoAction = (
    kind: 'expiry' | 'profile',
    saved: number,
    altText: string,
    restore: () => Promise<unknown>,
    label = 'Undo'
  ) => (
    <ToastAction
      altText={altText}
      onClick={() => {
        // Once: a second click finds its own write and does nothing.
        if (defaultsWritten[kind] !== saved) return changedSince()
        if (saving[kind]) return busyNotice()
        saving[kind] = true
        const undoing = restore()
        const undone = defaultsWritten[kind]
        // The page catching up after is separate: its failing isn't the
        // Undo's.
        void undoing
          .then(
            () => {
              toast({ title: 'Undone' })
              void settle().catch(() => {})
            },
            (failure) => {
              // Not undone: offered again unless another write started.
              toast({
                title: 'Couldn’t undo',
                description:
                  failure instanceof Error ? failure.message : undefined,
                variant: 'destructive',
                // Not when the server refused what's put back (a profile
                // deleted since): trying again can't help.
                action:
                  defaultsWritten[kind] === undone &&
                  !(
                    failure instanceof RefusedRequest &&
                    failure.status >= 400 &&
                    failure.status < 500 &&
                    failure.status !== 429
                  )
                    ? undoAction(kind, undone, altText, restore, 'Try again')
                    : undefined,
              })
            }
          )
          .finally(() => {
            saving[kind] = false
          })
      }}
    >
      {label}
    </ToastAction>
  )

  /** Saves the Default and says so, with Undo; false when it was refused. */
  const writeDefault = async (
    list: SavedProfiles,
    options: UploadSettingsOptions,
    done: () => void,
    notice: { title: string; description?: string }
  ) => {
    try {
      const writing = saveDefaultUploadSettings(list, options)
      // Undo only while no other write to the default started after this
      // one: counted as each starts, so read before this one answers.
      const written = defaultsWritten.profile
      const { undo } = await writing
      done()
      // Saved: the page catching up failing doesn't undo that.
      await settle().catch(() => {})
      toast({
        ...notice,
        action: undoAction('profile', written, 'Undo the new default', undo),
      })
      return true
    } catch (failure) {
      failed(failure, 'Couldn’t save the default')
      return false
    }
  }

  return {
    /** Shows a change to the profiles everywhere: the list, then the page. */
    settle,
    /** Makes this expiry the account's own; `done` clears the chip's choice. */
    async saveExpiry(
      next: { expiration: Expiration; action: ExpiryAction; label: string },
      previous: { expiration: Expiration; action: ExpiryAction },
      done: () => void
    ) {
      // One at a time: what a save replaces (and its Undo restores) must be
      // what the one before left, not what it started from.
      if (saving.expiry) return busyNotice()
      saving.expiry = true
      try {
        // Undo only while no other write (here or on Profile) started after
        // this one: counted as each starts.
        const writing = writeExpiry(next.expiration, next.action)
        const saved = defaultsWritten.expiry
        await writing
        done()
        // Saved: the page catching up failing doesn't undo that.
        await settle().catch(() => {})
        toast({
          title: 'Default expiry saved',
          description: `${next.label} for uploads and pastes from now on.`,
          action: undoAction(
            'expiry',
            saved,
            'Undo the new default expiry',
            () => writeExpiry(previous.expiration, previous.action)
          ),
        })
      } catch (failure) {
        failed(failure, 'Couldn’t save the default')
      }
      // Reached however the save ended: the catch only shows a notice.
      saving.expiry = false
    },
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
      if (saving.profile) {
        busyNotice()
        return false
      }
      saving.profile = true
      const saved = await writeDefault(
        list,
        options,
        done,
        title
          ? { title }
          : {
              title: 'Default saved',
              description: [DEFAULT_USE, note].filter(Boolean).join(' '),
            }
      )
      // Reached however the save ended: a refusal only shows a notice.
      saving.profile = false
      return saved
    },
  }
}
