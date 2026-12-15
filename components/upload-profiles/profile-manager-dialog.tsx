'use client'

import type { RefObject } from 'react'

import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from '@/components/ui/dialog'

import { ProfileManager } from './profile-manager'

/**
 * The upload profile manager over the page it was opened from, so what is
 * being done there (the chips picked on Upload, a form half filled in) stays
 * as it is. Closing returns the focus to `returnFocus`.
 */
export function ProfileManagerDialog({
  open,
  onOpenChange,
  returnFocus,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** What opened the dialog, such as the Profile chip. */
  returnFocus?: RefObject<HTMLElement | null>
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        // Done closes it; a corner button would sit on the manager's own.
        showCloseButton={false}
        onCloseAutoFocus={(event) => {
          if (!returnFocus?.current?.isConnected) return
          event.preventDefault()
          returnFocus.current.focus()
        }}
      >
        <ProfileManager />
        {/* The manager shows its own heading and which settings uploads
            use. These name the dialog, after it so they add no space above
            it. */}
        <DialogTitle className="sr-only">Upload profiles</DialogTitle>
        <DialogDescription className="sr-only">
          Uploads use your Default unless you choose another profile.
        </DialogDescription>
        <DialogFooter>
          <Button onClick={() => onOpenChange(false)}>Done</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
