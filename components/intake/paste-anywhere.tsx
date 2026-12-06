'use client'

import { Fragment, useCallback, useEffect, useRef, useState } from 'react'

import { usePathname, useRouter } from 'next/navigation'

import {
  AlertCircle,
  FileText,
  Files,
  Link as LinkIcon,
  Loader2,
  ShieldAlert,
  X,
} from 'lucide-react'

import { dropFolder } from '@/components/dashboard/drop-folder'
import { FolderName } from '@/components/dashboard/global-drop-zone'
import { Button } from '@/components/ui/button'
import { ToastAction } from '@/components/ui/toast'

import { openLinkSheet } from '@/lib/client/file-sheet'
import { type Gift, readGift, shortenAndCopy } from '@/lib/client/give'
import { handOff } from '@/lib/client/handoff'
import { isEditable, pasteClaimed } from '@/lib/client/paste-claim'
import { detectLanguage, suggestPasteName } from '@/lib/files/detect-language'
import { allows } from '@/lib/permissions/actions'
import { savedOutcome } from '@/lib/uploads/choices'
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
  canShorten: boolean
  canPaste: boolean
  /** A paste that can be made private (a credential link may only go there so). */
  privatePaste: boolean
  viewLinks: boolean
  /** Links can take over: shorten there with a chosen ending. */
  toLinks: boolean
}

function offered(next: Gift, access: Access) {
  if (next.kind === 'files') return access.canUpload
  if (next.kind === 'link') return access.canShorten || access.canPaste
  return access.canPaste
}

/** What the card's action does with what was pasted. */
type Plan = 'upload' | 'paste' | 'links' | 'shorten' | 'none'

function planFor(gift: Gift, access: Access): Plan {
  if (gift.kind === 'files') return 'upload'
  if (gift.kind === 'text') {
    // Text holding a secret goes only as a private paste.
    return gift.secret && !access.privatePaste ? 'none' : 'paste'
  }
  // A link carrying a credential is never shortened from here, as in
  // Find: Links shows it, where making it public is a deliberate step.
  if (gift.carries && access.toLinks) return 'links'
  if (gift.carries && !access.privatePaste) return 'none'
  if (!access.canShorten || gift.carries) {
    return access.canPaste ? 'paste' : 'none'
  }
  return 'shorten'
}

function linkLabel(carries: boolean, access: Access) {
  if (!carries) return access.canShorten ? 'Shorten' : 'Open in Paste'
  if (access.toLinks) return 'Open in Links'
  return access.privatePaste ? 'Open in Paste' : null
}

function actionLabel(gift: Gift, access: Access) {
  if (gift.kind === 'files') return 'Upload'
  if (gift.kind === 'link') return linkLabel(Boolean(gift.carries), access)
  return gift.secret && !access.privatePaste ? null : 'Open in Paste'
}

function giftTitle(gift: Gift) {
  if (gift.kind === 'files') {
    const images = gift.files.every((file) => file.type.startsWith('image/'))
    const size = gift.files.reduce((sum, file) => sum + file.size, 0)
    return `${plural(gift.files.length, images ? 'image' : 'file')} · ${formatBytes(size)}`
  }
  // A link that carries a credential is shown masked, with what it carries.
  if (gift.kind === 'link')
    return gift.carries
      ? maskLinkForDisplay(gift.url)
      : gift.url.replace(/^https?:\/\//, '')
  // A name made from text holding a secret could show the secret.
  return gift.secret
    ? plural(gift.lines, 'line')
    : `${plural(gift.lines, 'line')} · ${suggestPasteName(gift.text, detectLanguage(gift.text))}`
}

function linkDetail(gift: Extract<Gift, { kind: 'link' }>, access: Access) {
  if (!gift.carries)
    return access.canShorten
      ? 'A short link with a random ending, copied for you.'
      : 'Opens in Paste, where you choose how to share it.'
  if (access.toLinks)
    return `This link carries ${gift.carries}, so it isn’t shortened from here. Links shows it, and making it public is up to you.`
  return access.privatePaste
    ? `This link carries ${gift.carries}. It opens in Paste as a private paste.`
    : `This link carries ${gift.carries}, so it isn’t shortened or shared from here.`
}

function textDetail(gift: Extract<Gift, { kind: 'text' }>, access: Access) {
  if (!gift.secret) return 'Opens in Paste, where you choose how to share it.'
  return access.privatePaste
    ? `Looks like ${gift.secret}. It opens in Paste as a private paste.`
    : `Looks like ${gift.secret}, so it isn’t shared from here.`
}

/** Where pasted files go, as far as the saved settings say. */
function FilesDetail({
  saved,
  canShare,
  folderId,
}: {
  saved: SavedUploadSettings | null
  canShare: boolean
  folderId: string | null
}) {
  const outcome = saved ? savedOutcome(saved.effective, canShare) : null
  const parts = [
    {
      key: 'visibility',
      // Unknown until the saved settings load: not claimed either way.
      part: outcome && (outcome.visibility === 'PUBLIC' ? 'Public' : 'Private'),
    },
    { key: 'expires', part: outcome?.expires },
    {
      key: 'folder',
      part: folderId ? <FolderName key="folder" id={folderId} /> : 'Unfiled',
    },
    {
      key: 'profile',
      part: saved?.profile ? `${saved.profile.name} profile` : null,
    },
  ].filter(({ part }) => Boolean(part))
  return parts.map(({ key, part }, index) => (
    <Fragment key={key}>
      {index > 0 && ' · '}
      {part}
    </Fragment>
  ))
}

function GiftIcon({ gift, warn }: { gift: Gift; warn: boolean }) {
  if (warn) return <ShieldAlert className="h-4 w-4" aria-hidden="true" />
  if (gift.kind === 'files')
    return <Files className="h-4 w-4" aria-hidden="true" />
  if (gift.kind === 'link')
    return <LinkIcon className="h-4 w-4" aria-hidden="true" />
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
 * a link is shortened, text opens in Paste. Nothing pasted leaves the page
 * until the action is chosen.
 */
export function PasteAnywhere({
  maxSize,
  saved,
}: {
  maxSize: number
  saved: SavedUploadSettings | null
}) {
  const { user, can } = usePermissions()
  const router = useRouter()
  const { read: readDefaults, reading } = useFreshDefaults()
  const pathname = usePathname()
  const { toast } = useToast()
  const [gift, setGift] = useState<Gift | null>(null)
  const shownAt = useRef(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const returnFocus = useRef<HTMLElement | null>(null)
  // Each card is a generation; a request answers only the card that sent it.
  const generation = useRef(0)
  const action = useRef<HTMLButtonElement>(null)

  const canShorten = can('links.create')
  const canPaste = allows(user, 'createPaste')
  const viewLinks = allows(user, 'viewLinks')
  const access: Access = {
    canUpload: allows(user, 'uploadFiles'),
    canShorten,
    canPaste,
    privatePaste: canPaste && allows(user, 'shareFiles'),
    viewLinks,
    toLinks: canShorten && viewLinks,
  }

  const dismiss = useCallback(() => {
    // A shortening still on its way answers nothing once this is gone.
    generation.current += 1
    setGift(null)
    setError('')
    setBusy(false)
    const back = returnFocus.current
    returnFocus.current = null
    if (back?.isConnected) back.focus()
  }, [])

  useEffect(() => {
    const paste = (event: ClipboardEvent) => {
      if (
        event.defaultPrevented ||
        pasteClaimed() ||
        isEditable(event.target) ||
        somethingOpen() ||
        !event.clipboardData
      )
        return
      const next = readGift({
        files: Array.from(event.clipboardData.files),
        text: event.clipboardData.getData('text/plain'),
      })
      if (!next || !offered(next, access)) return
      event.preventDefault()
      if (!returnFocus.current)
        returnFocus.current =
          document.activeElement instanceof HTMLElement
            ? document.activeElement
            : null
      generation.current += 1
      if (next.kind === 'files') readDefaults()
      setGift(next)
      setError('')
      setBusy(false)
      shownAt.current = performance.now()
    }
    document.addEventListener('paste', paste)
    return () => document.removeEventListener('paste', paste)
  })

  // Moving to another page puts the card away.
  const [cardPath, setCardPath] = useState(pathname)
  if (cardPath !== pathname) {
    setCardPath(pathname)
    setGift(null)
  }

  // Focus goes to the action, or to Dismiss when the card has none.
  const dismissButton = useRef<HTMLButtonElement>(null)
  const confirming = useRef<number | null>(null)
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
      options: { folderId },
    })
    if (tooLarge.length)
      toast({
        title: `${plural(tooLarge.length, 'file')} over ${formatBytes(maxSize)}`,
        description: 'Those weren’t uploaded.',
        variant: 'destructive',
      })
    dismiss()
  }

  const shorten = async (url: string) => {
    setBusy(true)
    const sent = generation.current
    try {
      const made = await shortenAndCopy(url)
      toast({
        title: made.copied ? 'Short link copied' : 'Short link made',
        description: made.link.replace(/^https?:\/\//, ''),
        action: !viewLinks ? undefined : (
          <ToastAction
            altText="Manage the link"
            onClick={() => openLinkSheet(made.id)}
          >
            Manage
          </ToastAction>
        ),
      })
      if (generation.current === sent) dismiss()
    } catch (failure) {
      if (generation.current !== sent) return
      setBusy(false)
      setError(
        failure instanceof Error
          ? failure.message
          : 'Could not create the link. Try again.'
      )
    }
  }

  const customize = () => {
    if (gift.kind !== 'link') return
    handOff({ kind: 'link', url: gift.url })
    setGift(null)
    router.push('/dashboard/urls')
  }

  const act = async () => {
    setError('')
    const plan = planFor(gift, access)
    if (plan === 'upload' && gift.kind === 'files') return upload(gift.files)
    if (plan === 'links') return customize()
    if (plan === 'paste' && gift.kind === 'text')
      return openPaste(gift.text, Boolean(gift.secret))
    if (gift.kind !== 'link') return
    // A credential link becomes a private paste, never a public one.
    if (plan === 'paste') return openPaste(gift.url, Boolean(gift.carries))
    if (plan === 'shorten') await shorten(gift.url)
  }

  const confirm = () => {
    // A ref as well as `busy`: two presses in one frame both see it unset.
    // Per card: one pasted over a card still at work starts free.
    const card = generation.current
    if (busy || confirming.current === card) return
    confirming.current = card
    return act().finally(() => {
      if (confirming.current === card) confirming.current = null
    })
  }

  return (
    <PasteCard
      gift={gift}
      access={access}
      preview={preview}
      detail={
        gift.kind === 'files' ? (
          <FilesDetail
            saved={current}
            canShare={allows(user, 'shareFiles')}
            folderId={folderId}
          />
        ) : gift.kind === 'link' ? (
          linkDetail(gift, access)
        ) : (
          textDetail(gift, access)
        )
      }
      busy={busy}
      error={error}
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
      onCustomize={customize}
      onConfirm={() => void confirm()}
    />
  )
}

function PasteCard({
  gift,
  access,
  preview,
  detail,
  busy,
  error,
  actionRef,
  dismissRef,
  onKeyDown,
  onDismiss,
  onCustomize,
  onConfirm,
}: {
  gift: Gift
  access: Access
  preview: string | undefined
  detail: React.ReactNode
  busy: boolean
  error: string
  actionRef: React.RefObject<HTMLButtonElement | null>
  dismissRef: React.RefObject<HTMLButtonElement | null>
  onKeyDown: (event: React.KeyboardEvent) => void
  onDismiss: () => void
  onCustomize: () => void
  onConfirm: () => void
}) {
  const carries = gift.kind === 'link' && Boolean(gift.carries)
  const warn = carries || (gift.kind === 'text' && Boolean(gift.secret))
  const title = giftTitle(gift)
  const label = actionLabel(gift, access)
  return (
    <div className="pointer-events-none fixed inset-x-0 top-[5.5rem] z-40 flex justify-center px-4">
      <section
        aria-label="Pasted"
        onKeyDown={onKeyDown}
        className="pointer-events-auto w-full max-w-xl rounded-2xl border glass-float p-3 motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-top-2 sm:p-4"
      >
        <div className="flex items-start gap-3">
          <span
            className={cn(
              'flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-lg border',
              // A warning keeps its amber outline, which dark raised glass
              // would drop.
              warn
                ? 'border-warning/40 bg-warning/10 text-warning'
                : 'glass-raised'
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
              <pre className="mt-2 max-h-20 overflow-hidden glass-inset whitespace-pre-wrap break-all rounded-md px-2 py-1.5 font-mono text-[11px] leading-4 text-muted-foreground [mask-image:linear-gradient(to_bottom,black_60%,transparent)]">
                {gift.text.slice(0, 600)}
              </pre>
            )}
            {error && (
              <p
                role="alert"
                className="mt-1.5 flex items-start gap-1.5 text-xs text-destructive"
              >
                <AlertCircle
                  className="mt-px h-3.5 w-3.5 shrink-0"
                  aria-hidden="true"
                />
                {error}
              </p>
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
        <PasteCardActions
          offerEnding={gift.kind === 'link' && !carries && access.toLinks}
          label={label}
          retry={!!error && gift.kind === 'link'}
          busy={busy}
          actionRef={actionRef}
          onCustomize={onCustomize}
          onConfirm={onConfirm}
        />
      </section>
    </div>
  )
}

function PasteCardActions({
  offerEnding,
  label,
  retry,
  busy,
  actionRef,
  onCustomize,
  onConfirm,
}: {
  offerEnding: boolean
  label: string | null
  retry: boolean
  busy: boolean
  actionRef: React.RefObject<HTMLButtonElement | null>
  onCustomize: () => void
  onConfirm: () => void
}) {
  return (
    <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
      {offerEnding && (
        <Button variant="ghost" size="sm" disabled={busy} onClick={onCustomize}>
          Choose an ending
        </Button>
      )}
      {label && (
        <Button
          ref={actionRef}
          size="sm"
          disabled={busy}
          onClick={onConfirm}
          variant="default"
        >
          {busy && (
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          )}
          {retry ? 'Try again' : label}
          {
            <kbd className="ml-1 hidden rounded border border-current/30 px-1 font-sans text-[10px] opacity-70 sm:inline">
              ↵
            </kbd>
          }
        </Button>
      )}
    </div>
  )
}

/**
 * A link that carries a credential, shown by its host alone: the token can
 * be in the path as well as the query.
 */
function maskLinkForDisplay(url: string) {
  try {
    const parsed = new URL(url)
    return `${parsed.host}/…`
  } catch {
    return 'Link'
  }
}
