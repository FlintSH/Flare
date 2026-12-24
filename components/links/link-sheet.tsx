import { useEffect, useRef, useState } from 'react'

import { formatDistanceToNowStrict } from 'date-fns'
import { Loader2, Trash2 } from 'lucide-react'

import { CopyBar } from '@/components/file/sheet/copy-bar'
import { Row, rowTextClassName } from '@/components/file/sheet/rows'
import {
  SheetFrame,
  SheetPlaceholder,
  refusedFor,
} from '@/components/file/sheet/sheet-frame'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { SheetDescription, SheetTitle } from '@/components/ui/sheet'

import { linkCarriesCredential } from '@/lib/client/give'
import { RefusedRequest, apiRequest } from '@/lib/client/request'
import { withScheme } from '@/lib/links/compose'
import {
  type ShortLink,
  shortLinkUrl,
  validateShortLinkDestination,
} from '@/lib/links/url'
import { cn } from '@/lib/utils'

import { usePermissions } from '@/hooks/use-permissions'
import { useToast } from '@/hooks/use-toast'

import { useLinks } from './use-links'

/**
 * One short link's home, in the same frame as a file's: the link to copy, a
 * QR code, where it leads (changed in place), its clicks, and delete.
 */
export function LinkSheet({
  id,
  open,
  panelRef,
  onClose,
}: {
  id: string
  open: boolean
  panelRef: React.Ref<HTMLDivElement>
  onClose: () => void
}) {
  const { query, links, change, refreshList } = useLinks(id)
  const link = links.find((entry) => entry.id === id)
  const status = link
    ? 'ready'
    : query.isPending
      ? 'loading'
      : query.isError && !refusedFor(query.error)
        ? 'failed'
        : 'missing'

  return (
    <SheetFrame
      ref={panelRef}
      open={open}
      onClose={onClose}
      aria-busy={status === 'loading'}
    >
      {link ? (
        <LinkSheetBody
          link={link}
          onSaved={(saved) => change(() => [saved])}
          onDeleted={() => {
            refreshList()
            onClose()
          }}
        />
      ) : (
        <SheetPlaceholder
          status={status}
          missing={{
            title: 'This link isn’t here',
            description: 'It may have been deleted.',
          }}
          failed="Couldn’t open it"
          onRetry={() => void query.refetch()}
        />
      )}
    </SheetFrame>
  )
}

/** An address that wraps after its slashes and before ? and &, not mid-word. */
function withBreaks(address: string) {
  return address
    .split(/(?<=[/?&])/)
    .flatMap((part, index) => (index ? [<wbr key={index} />, part] : [part]))
}

/** Where a link leads, by its site: what people know it as. */
function destinationHost(url: string) {
  try {
    return new URL(url).host.replace(/^www\./, '')
  } catch {
    return url
  }
}

/** Loaded on demand: most sheets never need a QR code made. */
async function makeQrCode(text: string) {
  const QRCode = await import('qrcode')
  return QRCode.toDataURL(text, {
    margin: 2,
    // Sharp enough to print: the size the old QR dialog downloaded.
    width: 768,
    errorCorrectionLevel: 'M',
  })
}

function failureMessage(failure: unknown) {
  return failure instanceof Error ? failure.message : undefined
}

function LinkSheetBody({
  link,
  onSaved,
  onDeleted,
}: {
  link: ShortLink
  onSaved: (link: ShortLink) => void
  onDeleted: () => void
}) {
  const { can } = usePermissions()
  const { toast } = useToast()
  const canEdit = can('links.create') && can('links.delete')
  const canDelete = can('links.delete')
  const short = shortLinkUrl(link.shortCode, window.location.origin)
  const [destination, setDestination] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [invalid, setInvalid] = useState<string | null>(null)
  // A ref as well as `busy`: two presses in one frame both see it unset.
  const running = useRef(false)
  // Closing the field puts focus back on Change.
  const closeDestination = () => {
    setDestination(null)
    setInvalid(null)
    requestAnimationFrame(() =>
      document
        .querySelector<HTMLElement>('[data-edit-trigger="destination"]')
        ?.focus()
    )
  }

  const save = async () => {
    if (destination === null || busy || running.current) return
    // Checked here first, with the reason under the field.
    const invalidReason = validateShortLinkDestination(
      withScheme(destination.trim())
    )
    if (invalidReason) return setInvalid(invalidReason)
    setInvalid(null)
    running.current = true
    setBusy(true)
    try {
      const updated = await apiRequest<ShortLink>(`/api/urls/${link.id}`, {
        method: 'PATCH',
        body: { url: withScheme(destination.trim()) },
        fallback: 'Try again.',
      })
      // Shown from what was saved, even if the reload after it fails.
      onSaved(updated)
      closeDestination()
      toast({ title: 'Destination changed' })
    } catch (failure) {
      toast({
        title: 'Couldn’t save the destination',
        description: failureMessage(failure),
        variant: 'destructive',
      })
    }
    running.current = false
    setBusy(false)
  }
  const remove = async () => {
    if (running.current) return
    running.current = true
    setBusy(true)
    try {
      await apiRequest(`/api/urls/${link.id}`, {
        method: 'DELETE',
        fallback: 'Your link still works. Try again.',
      })
      onDeleted()
      toast({ title: 'Link deleted' })
    } catch (failure) {
      running.current = false
      setBusy(false)
      toast({
        title: 'Couldn’t delete the link',
        description:
          failure instanceof RefusedRequest
            ? failure.message
            : 'Deletion unconfirmed. Refresh your links to check.',
        variant: 'destructive',
      })
    }
  }

  return (
    <>
      <header className="flex items-start gap-3 px-5 pb-4 pr-14 pt-5">
        <div className="min-w-0 flex-1">
          <SheetTitle className="truncate text-base font-semibold">
            {destinationHost(link.targetUrl)}
          </SheetTitle>
          <SheetDescription className="text-xs">
            Short link · made{' '}
            {formatDistanceToNowStrict(new Date(link.createdAt), {
              addSuffix: true,
            })}
          </SheetDescription>
        </div>
      </header>

      {/* The header and footer stay; what is between them scrolls. */}
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="border-t border-border/60">
          <CopyBar link={short} />
        </div>

        <dl className="divide-y divide-border/60 border-t border-border/60">
          <Row label="Leads to">
            {destination === null ? (
              <div className={cn(rowTextClassName, 'gap-1')}>
                <a
                  href={link.targetUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="min-w-0 flex-1 break-words underline-offset-4 hover:underline"
                >
                  {withBreaks(link.targetUrl.replace(/^https:\/\//, ''))}
                </a>
                {canEdit && (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-8"
                    data-edit-trigger="destination"
                    disabled={busy}
                    onClick={() => setDestination(link.targetUrl)}
                  >
                    Change
                  </Button>
                )}
              </div>
            ) : (
              <DestinationEditor
                destination={destination}
                current={link.targetUrl}
                busy={busy}
                invalid={invalid}
                onChange={(value) => {
                  setDestination(value)
                  setInvalid(null)
                }}
                onSave={() => void save()}
                onClose={closeDestination}
              />
            )}
          </Row>
          <Row label="Clicks">
            <span
              className={cn(
                rowTextClassName,
                'tabular-nums text-muted-foreground'
              )}
            >
              {link.clicks.toLocaleString('en-US')}
            </span>
          </Row>
          <Row label="QR code">
            <QrCode short={short} shortCode={link.shortCode} />
          </Row>
        </dl>
      </div>

      {/* Delete is the footer's one action; without it there's no footer. */}
      {canDelete && <DeleteFooter busy={busy} onDelete={() => void remove()} />}
    </>
  )
}

function DestinationEditor({
  destination,
  current,
  busy,
  invalid,
  onChange,
  onSave,
  onClose,
}: {
  destination: string
  current: string
  busy: boolean
  invalid: string | null
  onChange: (value: string) => void
  onSave: () => void
  onClose: () => void
}) {
  // The new destination, said before it's public, as everywhere else.
  const carries = linkCarriesCredential(withScheme(destination.trim()))
  return (
    <div className="space-y-1.5">
      <form
        data-inline-editor
        // Esc anywhere in the field (its buttons too) closes it.
        onKeyDown={(event) => {
          if (event.key !== 'Escape') return
          event.stopPropagation()
          // Not while it saves: a failed save keeps the field.
          if (!busy) onClose()
        }}
        // Bare addresses (example.com/page) are fine: Flare adds
        // https:// itself, so the browser's URL check stays out.
        noValidate
        className="flex items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault()
          onSave()
        }}
      >
        <Input
          autoFocus
          type="url"
          aria-label="New destination"
          readOnly={busy}
          aria-invalid={Boolean(invalid)}
          aria-describedby="destination-note"
          value={destination}
          onChange={(event) => onChange(event.target.value)}
          className="h-8 min-w-0 flex-1"
        />
        <Button
          type="submit"
          size="sm"
          className="h-8"
          disabled={
            busy ||
            !destination.trim() ||
            withScheme(destination.trim()) === current
          }
        >
          {busy && <Loader2 className="h-4 w-4 animate-spin" />}
          Save
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-8"
          disabled={busy}
          onClick={onClose}
        >
          Cancel
        </Button>
      </form>
      <p
        id="destination-note"
        role={invalid ? 'alert' : undefined}
        className={cn(
          'text-xs',
          invalid
            ? 'text-destructive'
            : carries
              ? 'font-medium text-warning'
              : 'text-muted-foreground'
        )}
      >
        {invalid ??
          (carries
            ? `This address contains ${carries}. Anyone with the short link could use it.`
            : 'After you save, the short link opens this address for everyone.')}
      </p>
    </div>
  )
}

function QrCode({ short, shortCode }: { short: string; shortCode: string }) {
  const [qr, setQr] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    makeQrCode(short)
      .then((url) => live && setQr(url))
      // Shown as unavailable rather than loading for ever.
      .catch(() => live && setQr('failed'))
    return () => {
      live = false
    }
  }, [short])
  return (
    <div className="flex items-start gap-3">
      {qr === 'failed' ? (
        <span className={cn(rowTextClassName, 'text-muted-foreground')}>
          Couldn’t generate the QR code.
        </span>
      ) : qr ? (
        <img
          src={qr}
          alt={`QR code for ${short}`}
          className="h-20 w-20 rounded-md bg-white p-1"
        />
      ) : (
        <div className="h-20 w-20 animate-pulse rounded-md bg-muted" />
      )}
      {qr && qr !== 'failed' && (
        <Button variant="ghost" size="sm" className="ml-auto h-8" asChild>
          <a href={qr} download={`${shortCode}-qr.png`}>
            Download
          </a>
        </Button>
      )}
    </div>
  )
}

function DeleteFooter({
  busy,
  onDelete,
}: {
  busy: boolean
  onDelete: () => void
}) {
  const [confirming, setConfirming] = useState(false)
  return (
    <footer className="flex shrink-0 flex-wrap items-center gap-2 border-t border-border/60 bg-overlay px-5 py-4">
      {confirming ? (
        <span className="ml-auto flex items-center gap-1">
          <Button
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => setConfirming(false)}
          >
            Keep
          </Button>
          <Button
            variant="destructive"
            size="sm"
            disabled={busy}
            onClick={onDelete}
          >
            Delete link
          </Button>
        </span>
      ) : (
        <Button
          variant="ghost"
          size="sm"
          className="ml-auto text-destructive hover:bg-danger/10 hover:text-destructive"
          onClick={() => setConfirming(true)}
        >
          <Trash2 className="h-4 w-4" />
          Delete
        </Button>
      )}
    </footer>
  )
}
