import { useEffect, useRef, useState } from 'react'

import { FileText, Files, ShieldAlert, X } from 'lucide-react'

import { dropFolder } from '@/components/dashboard/drop-folder'
import {
  type QuickUploadProps,
  QuickUploadSummary,
} from '@/components/dashboard/global-drop-zone'
import { Button } from '@/components/ui/button'
import { useLazyPreview } from '@/components/upload/use-lazy-preview'

import { type Gift, readGift } from '@/lib/client/give'
import { handOff } from '@/lib/client/handoff'
import { isEditable, pasteClaimed } from '@/lib/client/paste-claim'
import { detectLanguage, suggestPasteName } from '@/lib/files/detect-language'
import { allows } from '@/lib/permissions/actions'
import { usePathname, useRouter } from '@/lib/router/navigation'
import { quickUploadOptions } from '@/lib/uploads/choices'
import { uploadTray } from '@/lib/uploads/tray'
import { cn, countOf, formatBytes } from '@/lib/utils'

import { toastError } from '@/hooks/toast-error'
import { useFreshDefaults } from '@/hooks/use-fresh-defaults'
import { usePermissions } from '@/hooks/use-permissions'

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

const isImage = (file: File) => file.type.startsWith('image/')

function giftTitle(gift: Gift) {
  if (gift.kind === 'files') {
    const images = gift.files.every(isImage)
    const size = gift.files.reduce((sum, file) => sum + file.size, 0)
    return `${countOf(gift.files.length, images ? 'image' : 'file')} · ${formatBytes(size)}`
  }
  // A name made from text holding a secret could show the secret.
  const lines = countOf(gift.lines, 'line')
  return gift.secret
    ? lines
    : `${lines} · ${suggestPasteName(gift.text, detectLanguage(gift.text))}`
}

function textDetail(secret: string | null) {
  return secret
    ? `May contain ${secret}. Opens as a private paste.`
    : 'Review the text before sharing.'
}

/** Captures the paste and keeps its focus, keyboard and confirmation state. */
function usePasteCard(maxSize: number | null) {
  const { user } = usePermissions()
  const router = useRouter()
  const { read: readDefaults, reading } = useFreshDefaults()
  const pathname = usePathname()
  const [gift, setGift] = useState<Gift | null>(null)
  const shownAt = useRef(0)
  const returnFocus = useRef<HTMLElement | null>(null)

  const dismiss = () => {
    setGift(null)
    if (returnFocus.current?.isConnected) returnFocus.current.focus()
  }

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
      if (
        !next ||
        !allows(user, next.kind === 'files' ? 'uploadFiles' : 'createPaste')
      ) {
        if (gift) dismiss()
        return
      }
      event.preventDefault()
      if (!gift)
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

  // The upload preview owns the object URL until the pasted image changes.
  const image = gift?.kind === 'files' ? gift.files.find(isImage) : undefined
  const [preview] = useLazyPreview({ type: image?.type ?? '' }, image ?? null)
  if (!gift) return null

  const folderId = dropFolder(window.location, user)
  const confirm = () => {
    if (gift.kind === 'text') {
      handOff({ kind: 'text', text: gift.text, private: Boolean(gift.secret) })
      setGift(null)
      router.push('/dashboard/paste')
      return
    }

    const tooLarge = uploadTray().add(gift.files, maxSize, {
      options: quickUploadOptions(folderId),
    })
    if (tooLarge.length && maxSize !== null)
      toastError(
        `${countOf(tooLarge.length, 'file')} over ${formatBytes(maxSize)}`,
        'Those weren’t uploaded.'
      )
    dismiss()
  }

  const onKeyDown = (event: React.KeyboardEvent) => {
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
  }

  return {
    gift,
    preview,
    user,
    folderId,
    reading,
    onKeyDown,
    dismiss,
    confirm,
  }
}

/**
 * Paste anywhere: on any dashboard page without its own paste handling,
 * something pasted while no field has focus gets a card under the bar that
 * says what it is and offers the one thing to do with it. Files upload,
 * text opens in Paste. Nothing pasted leaves the page
 * until the action is chosen.
 */
export function PasteAnywhere({ maxSize, saved }: QuickUploadProps) {
  const card = usePasteCard(maxSize)
  const action = useRef<HTMLButtonElement>(null)
  const gift = card?.gift
  useEffect(() => {
    if (gift) action.current?.focus({ preventScroll: true })
  }, [gift])
  if (!gift) return null
  const { preview } = card
  const warn = gift.kind === 'text' && Boolean(gift.secret)
  const Icon = warn ? ShieldAlert : gift.kind === 'files' ? Files : FileText
  const title = giftTitle(gift)
  return (
    <div className="pointer-events-none fixed inset-x-0 top-[5.5rem] z-40 flex justify-center px-4">
      <section
        aria-label="Pasted"
        onKeyDown={card.onKeyDown}
        className="pointer-events-auto w-full max-w-xl rounded-2xl border border-border bg-overlay p-3 shadow-xl shadow-black/20 animate-in fade-in-0 slide-in-from-top-2 dark:shadow-black/60 sm:p-4"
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
              <Icon className="h-4 w-4" />
            )}
          </span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium" title={title}>
              {title}
            </p>
            <p className="mt-0.5 text-pretty text-xs text-muted-foreground">
              {gift.kind === 'files' ? (
                // Claimed only once the defaults read on opening are in.
                <QuickUploadSummary
                  saved={card.reading ? null : saved}
                  canShare={allows(card.user, 'shareFiles')}
                  folderId={card.folderId}
                />
              ) : (
                textDetail(gift.secret)
              )}
            </p>
            {/* Text that seems to hold a secret isn't previewed at all: it may
                hold more than the one the card names. */}
            {gift.kind === 'text' && !gift.secret && (
              <pre className="mt-2 max-h-20 overflow-hidden whitespace-pre-wrap [overflow-wrap:anywhere] rounded-md bg-muted/40 px-2 py-1.5 font-mono text-xs text-muted-foreground [mask-image:linear-gradient(to_bottom,black_60%,transparent)]">
                {gift.text.slice(0, 600)}
              </pre>
            )}
          </div>
          <Button
            variant="ghost"
            size="icon"
            className="-mr-1 -mt-1 h-8 w-8 shrink-0 text-muted-foreground"
            aria-label="Dismiss"
            title="Dismiss (Esc)"
            onClick={card.dismiss}
          >
            <X className="h-4 w-4" />
          </Button>
        </div>
        <div className="mt-3 flex justify-end">
          <Button ref={action} size="sm" onClick={card.confirm}>
            {gift.kind === 'files' ? 'Upload' : 'Open in Paste'}
            <kbd className="opacity-80 ml-1 hidden rounded border border-current px-1 font-sans text-xs sm:inline">
              ↵
            </kbd>
          </Button>
        </div>
      </section>
    </div>
  )
}
