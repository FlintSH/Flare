'use client'

import { useCallback, useEffect, useRef, useState } from 'react'

import { usePathname, useRouter } from 'next/navigation'

import { FileText, Files, ShieldAlert, X } from 'lucide-react'

import { dropFolder } from '@/components/dashboard/drop-folder'
import { QuickUploadSummary } from '@/components/dashboard/global-drop-zone'
import { Button } from '@/components/ui/button'

import { type Gift, readGift } from '@/lib/client/give'
import { handOff } from '@/lib/client/handoff'
import { isEditable, pasteClaimed } from '@/lib/client/paste-claim'
import { detectLanguage, suggestPasteName } from '@/lib/files/detect-language'
import { allows } from '@/lib/permissions/actions'
import { quickUploadOptions } from '@/lib/uploads/choices'
import type { SavedUploadSettings } from '@/lib/uploads/saved-settings'
import { uploadTray } from '@/lib/uploads/tray'
import { cn, formatBytes } from '@/lib/utils'

import { useFreshDefaults } from '@/hooks/use-fresh-defaults'
import { usePermissions } from '@/hooks/use-permissions'
import { useToast } from '@/hooks/use-toast'

/** Enter does nothing this long after the card appears, so a reflex can't confirm it. */
const SETTLE_MS = 400

/**
 * Menus, popovers, dialogs and the lightbox own the keyboard while open. A
 * tooltip is a popper too, but owns nothing.
 */
function somethingOpen() {
  return Boolean(
    document.querySelector(
      '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [data-radix-popper-content-wrapper]:not(:has([role="tooltip"]))'
    )
  )
}

const plural = (count: number, word: string) =>
  `${count} ${count === 1 ? word : `${word}s`}`

type Access = {
  canUpload: boolean
  canPaste: boolean
  /** A paste that can be made private. */
  privatePaste: boolean
}

function offered(next: Gift, access: Access) {
  if (next.kind === 'files') return access.canUpload
  return access.canPaste
}

function actionLabel(gift: Gift, access: Access) {
  if (gift.kind === 'files') return 'Upload'
  return gift.secret && !access.privatePaste ? null : 'Open in Paste'
}

function giftTitle(gift: Gift) {
  if (gift.kind === 'files') {
    const images = gift.files.every((file) => file.type.startsWith('image/'))
    const size = gift.files.reduce((sum, file) => sum + file.size, 0)
    return `${plural(gift.files.length, images ? 'image' : 'file')} · ${formatBytes(size)}`
  }
  // A name made from text holding a secret could show the secret.
  return gift.secret
    ? plural(gift.lines, 'line')
    : `${plural(gift.lines, 'line')} · ${suggestPasteName(gift.text, detectLanguage(gift.text))}`
}

function textDetail(gift: Extract<Gift, { kind: 'text' }>, access: Access) {
  if (!gift.secret) return 'Opens in Paste, where you choose how to share it.'
  return access.privatePaste
    ? `Looks like ${gift.secret}. It opens in Paste as a private paste.`
    : `Looks like ${gift.secret}, so it isn’t shared from here.`
}

function GiftIcon({ gift, warn }: { gift: Gift; warn: boolean }) {
  if (warn) return <ShieldAlert className="h-4 w-4" aria-hidden="true" />
  if (gift.kind === 'files')
    return <Files className="h-4 w-4" aria-hidden="true" />
  return <FileText className="h-4 w-4" aria-hidden="true" />
}

/** A pasted image shows itself; its address is let go with the card. */
function usePastedImage(gift: Gift | null) {
  const image =
    gift?.kind === 'files'
      ? gift.files.find((file) => file.type.startsWith('image/'))
      : undefined
  const [shown, setShown] = useState<{ image: File; url: string } | null>(null)
  useEffect(() => {
    if (!image) return
    const url = URL.createObjectURL(image)
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the object URL is a browser resource made after mount and revoked by this cleanup
    setShown({ image, url })
    return () => URL.revokeObjectURL(url)
  }, [image])
  return shown && shown.image === image ? shown.url : undefined
}

/**
 * Paste anywhere: on any dashboard page without its own paste handling,
 * something pasted while no field has focus gets a card under the bar that
 * says what it is and offers the one thing to do with it. Files upload,
 * text opens in Paste. Nothing pasted leaves the page
 * until the action is chosen.
 */
export function PasteAnywhere({
  maxSize,
  saved,
}: {
  maxSize: number | null
  saved: SavedUploadSettings | null
}) {
  const { user } = usePermissions()
  const router = useRouter()
  const { read: readDefaults, reading } = useFreshDefaults()
  const pathname = usePathname()
  const { toast } = useToast()
  const [gift, setGift] = useState<Gift | null>(null)
  const shownAt = useRef(0)
  const returnFocus = useRef<HTMLElement | null>(null)
  const action = useRef<HTMLButtonElement>(null)

  const canPaste = allows(user, 'createPaste')
  const access: Access = {
    canUpload: allows(user, 'uploadFiles'),
    canPaste,
    privatePaste: canPaste && allows(user, 'shareFiles'),
  }

  const dismiss = useCallback(() => {
    setGift(null)
    const back = returnFocus.current
    returnFocus.current = null
    if (back?.isConnected) back.focus()
  }, [])

  useEffect(() => {
    const paste = (event: ClipboardEvent) => {
      if (
        pasteClaimed() ||
        isEditable(event.target) ||
        somethingOpen() ||
        !event.clipboardData
      )
        return
      if (event.defaultPrevented) {
        // Upload already started the pasted files. Retire the earlier
        // text card so Enter can't still confirm it.
        if (gift && event.clipboardData.files.length) dismiss()
        return
      }
      const next = readGift({
        files: Array.from(event.clipboardData.files),
        text: event.clipboardData.getData('text/plain'),
      })
      if (!next || !offered(next, access)) {
        if (gift) dismiss()
        return
      }
      event.preventDefault()
      if (!returnFocus.current)
        returnFocus.current =
          document.activeElement instanceof HTMLElement
            ? document.activeElement
            : null
      if (next.kind === 'files') readDefaults()
      setGift(next)
      shownAt.current = performance.now()
    }
    // Upload takes files on document first, regardless of component mount order.
    window.addEventListener('paste', paste)
    return () => window.removeEventListener('paste', paste)
  })

  // Moving to another page puts the card away.
  const [cardPath, setCardPath] = useState(pathname)
  if (cardPath !== pathname) {
    setCardPath(pathname)
    setGift(null)
  }

  // Focus goes to the action, or to Dismiss when the card has none.
  const dismissButton = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!gift) return
    ;(action.current ?? dismissButton.current)?.focus({ preventScroll: true })
  }, [gift])
  // Leaving the card any way but Dismiss lets go of where focus was.
  useEffect(() => {
    if (!gift) returnFocus.current = null
  }, [gift])

  const preview = usePastedImage(gift)

  if (!gift) return null

  const folderId =
    typeof window === 'undefined' ? null : dropFolder(window.location, user)
  // Claimed only once the defaults read on opening are in.
  const current = reading ? null : saved

  const openPaste = (text: string, isPrivate: boolean) => {
    handOff({ kind: 'text', text, private: isPrivate })
    setGift(null)
    router.push('/dashboard/paste')
  }

  const upload = (files: File[]) => {
    const tooLarge = uploadTray().add(files, maxSize, {
      options: quickUploadOptions(folderId),
    })
    if (tooLarge.length && maxSize !== null)
      toast({
        title: `${plural(tooLarge.length, 'file')} over ${formatBytes(maxSize)}`,
        description: 'Those weren’t uploaded.',
        variant: 'destructive',
      })
    dismiss()
  }

  const confirm = () => {
    if (gift.kind === 'files') upload(gift.files)
    else if (!gift.secret || access.privatePaste)
      openPaste(gift.text, Boolean(gift.secret))
  }

  return (
    <PasteCard
      gift={gift}
      access={access}
      preview={preview}
      detail={
        gift.kind === 'files' ? (
          // Where pasted files go, as far as the saved settings say.
          <QuickUploadSummary
            saved={current}
            canShare={allows(user, 'shareFiles')}
            folderId={folderId}
          />
        ) : (
          textDetail(gift, access)
        )
      }
      actionRef={action}
      dismissRef={dismissButton}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault()
          dismiss()
        }
        // Enter can't confirm a moment after the card appears.
        if (
          event.key === 'Enter' &&
          performance.now() - shownAt.current < SETTLE_MS
        )
          event.preventDefault()
      }}
      onDismiss={dismiss}
      onConfirm={confirm}
    />
  )
}

function PasteCard({
  gift,
  access,
  preview,
  detail,
  actionRef,
  dismissRef,
  onKeyDown,
  onDismiss,
  onConfirm,
}: {
  gift: Gift
  access: Access
  preview: string | undefined
  detail: React.ReactNode
  actionRef: React.RefObject<HTMLButtonElement | null>
  dismissRef: React.RefObject<HTMLButtonElement | null>
  onKeyDown: (event: React.KeyboardEvent) => void
  onDismiss: () => void
  onConfirm: () => void
}) {
  const warn = gift.kind === 'text' && Boolean(gift.secret)
  const title = giftTitle(gift)
  const label = actionLabel(gift, access)
  return (
    <div className="pointer-events-none fixed inset-x-0 top-[5.5rem] z-40 flex justify-center px-4">
      <section
        aria-label="Pasted"
        onKeyDown={onKeyDown}
        className="pointer-events-auto w-full max-w-xl rounded-2xl border border-border bg-overlay p-3 shadow-xl shadow-black/20 motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-top-2 dark:shadow-black/60 sm:p-4"
      >
        <div className="flex items-start gap-3">
          <span
            className={cn(
              'flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-lg border bg-muted/50',
              warn && 'border-warning/40 bg-warning/10 text-warning'
            )}
          >
            {preview ? (
              <img
                src={preview}
                alt=""
                className="h-full w-full object-cover"
              />
            ) : (
              <GiftIcon gift={gift} warn={warn} />
            )}
          </span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium" title={title}>
              {title}
            </p>
            <p className="mt-0.5 text-pretty text-xs text-muted-foreground">
              {detail}
            </p>
            {/* Text that seems to hold a secret isn't previewed at all: it may
                hold more than the one the card names. */}
            {gift.kind === 'text' && !gift.secret && (
              <pre className="mt-2 max-h-20 overflow-hidden whitespace-pre-wrap break-all rounded-md bg-muted/40 px-2 py-1.5 font-mono text-[11px] leading-4 text-muted-foreground [mask-image:linear-gradient(to_bottom,black_60%,transparent)]">
                {gift.text.slice(0, 600)}
              </pre>
            )}
          </div>
          <Button
            variant="ghost"
            size="icon"
            className="-mr-1 -mt-1 h-8 w-8 shrink-0 text-muted-foreground"
            ref={dismissRef}
            aria-label="Dismiss"
            title="Dismiss (Esc)"
            onClick={onDismiss}
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </Button>
        </div>
        {label && (
          <div className="mt-3 flex justify-end">
            <Button ref={actionRef} size="sm" onClick={onConfirm}>
              {label}
              <kbd className="ml-1 hidden rounded border border-current/30 px-1 font-sans text-[10px] opacity-70 sm:inline">
                ↵
              </kbd>
            </Button>
          </div>
        )}
      </section>
    </div>
  )
}
