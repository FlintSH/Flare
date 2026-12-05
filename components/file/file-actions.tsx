'use client'

import { useEffect, useState } from 'react'

import {
  Check,
  Copy,
  Download,
  ExternalLink,
  Link,
  Loader2,
  type LucideIcon,
  ScanText,
} from 'lucide-react'

import { decodeText } from '@/components/file/viewer/preview-text'
import type { FileViewerFile } from '@/components/file/viewer/types'
import { OcrDialog } from '@/components/shared/ocr-dialog'
import { Button } from '@/components/ui/button'
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip'

import { type FileUrls, fileUrls } from '@/lib/files/urls'
import { cn } from '@/lib/utils'

import { useHydrated } from '@/hooks/use-hydrated'
import { useOcr } from '@/hooks/use-ocr'
import { useToast } from '@/hooks/use-toast'

/**
 * The file's content as text, decoded as the preview decodes it so a UTF-16
 * file copies as text.
 */
async function fileText(url: string) {
  const response = await fetch(url)
  if (!response.ok) throw new Error('Could not load file content')
  return decodeText(new Uint8Array(await response.arrayBuffer()))
}

interface FileActionsProps {
  file: Pick<FileViewerFile, 'id' | 'name' | 'urlPath'>
  verifiedPassword?: string
  showOcr?: boolean
  isTextBased?: boolean
  /**
   * A toolbar beside the file's name, or a stack under it on the small card
   * of a file without a preview.
   */
  layout?: 'toolbar' | 'stack'
}

export function FileActions({
  file,
  verifiedPassword,
  showOcr = false,
  isTextBased = false,
  layout = 'toolbar',
}: FileActionsProps) {
  const { toast } = useToast()
  // Made once hydrated, so the actions stay disabled until they can run.
  const urls: FileUrls | undefined = useHydrated()
    ? fileUrls(
        { id: file.id, urlPath: file.urlPath },
        { password: verifiedPassword }
      )
    : undefined
  const ocr = useOcr(urls?.ocr)

  const [copied, setCopied] = useState<'link' | 'text'>()
  const [isCopyingText, setIsCopyingText] = useState(false)

  useEffect(() => {
    if (!copied) return
    const timeout = window.setTimeout(() => setCopied(undefined), 2500)
    return () => window.clearTimeout(timeout)
  }, [copied])

  const download = () => {
    if (!urls) return
    const link = document.createElement('a')
    link.href = urls.download
    link.download = file.name
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
  }

  const openRaw = () => {
    if (urls) window.open(urls.raw, '_blank', 'noopener')
  }

  const toolbar = layout === 'toolbar'

  // Where the toolbar shows icons without their names (below Tailwind's
  // `lg`), a copied link or text is confirmed in a toast as well: the icon
  // that changes is under the finger that tapped it.
  const confirm = (title: string, description?: string) => {
    if (toolbar && !window.matchMedia('(min-width: 1024px)').matches)
      toast({ title, description })
  }

  const handleCopyLink = async () => {
    try {
      await navigator.clipboard.writeText(
        fileUrls(file, { origin: window.location.origin }).page
      )
      setCopied('link')
      confirm('Link copied')
    } catch {
      toast({
        title: 'Couldn’t copy the link',
        description: 'Copy the address from your browser instead.',
        variant: 'destructive',
      })
    }
  }

  const handleCopyText = async () => {
    if (!urls) return
    setIsCopyingText(true)
    try {
      await navigator.clipboard.writeText(await fileText(urls.content))
      setCopied('text')
      confirm('Text copied', 'File content is ready to paste.')
    } catch {
      toast({
        title: 'Couldn’t copy the text',
        description: 'Please try again.',
        variant: 'destructive',
      })
    }
    setIsCopyingText(false)
  }

  return (
    <TooltipProvider delayDuration={200}>
      <div
        className={cn(
          'flex w-full gap-2',
          toolbar ? 'items-center sm:w-auto' : 'flex-col'
        )}
        role="group"
        aria-label="File actions"
      >
        <Button
          size="sm"
          onClick={download}
          disabled={!urls}
          className={cn(
            toolbar ? 'h-9 min-w-0 flex-1 sm:h-8 sm:flex-none' : 'h-10 w-full'
          )}
        >
          <Download className="h-4 w-4" aria-hidden="true" />
          Download
        </Button>
        <div className={cn(toolbar ? 'contents' : 'grid grid-cols-2 gap-2')}>
          <SecondaryAction
            label={copied === 'link' ? 'Link copied' : 'Copy link'}
            icon={copied === 'link' ? Check : Link}
            onClick={() => void handleCopyLink()}
            toolbar={toolbar}
            disabled={!urls}
            live
            done={copied === 'link'}
          />
          {isTextBased && (
            <SecondaryAction
              {...copyTextLook(isCopyingText, copied === 'text')}
              onClick={() => void handleCopyText()}
              toolbar={toolbar}
              disabled={!urls || isCopyingText}
              live
              spinning={isCopyingText}
              done={copied === 'text'}
            />
          )}
          {showOcr && (
            <SecondaryAction
              label={ocr.loading ? 'Reading image…' : 'Extract text'}
              icon={ocr.loading ? Loader2 : ScanText}
              onClick={() => void ocr.extract()}
              toolbar={toolbar}
              disabled={!urls || ocr.loading}
              spinning={ocr.loading}
            />
          )}
          <SecondaryAction
            label="Open original"
            icon={ExternalLink}
            onClick={openRaw}
            toolbar={toolbar}
            disabled={!urls}
            hint=" in a new tab"
          />
        </div>
        <OcrDialog {...ocr.dialog} />
      </div>
    </TooltipProvider>
  )
}

function copyTextLook(copying: boolean, copied: boolean) {
  if (copying) return { label: 'Copying…', icon: Loader2 }
  if (copied) return { label: 'Text copied', icon: Check }
  return { label: 'Copy text', icon: Copy }
}

// In the toolbar the secondary actions are icons until there is room for
// their names. Until then the name is the button's accessible name and a
// tooltip that hover and keyboard focus both open. On the small card they
// keep their names at every width.
function SecondaryAction({
  label,
  icon: Icon,
  onClick,
  toolbar,
  disabled,
  live,
  spinning,
  done,
  hint,
}: {
  label: string
  icon: LucideIcon
  onClick: () => void
  toolbar: boolean
  disabled?: boolean
  /** Announce the name when it changes, as after copying. */
  live?: boolean
  spinning?: boolean
  done?: boolean
  /** More of the name for screen readers only. */
  hint?: string
}) {
  const button = (
    <Button
      variant="outline"
      size="sm"
      onClick={onClick}
      disabled={disabled}
      aria-live={live ? 'polite' : undefined}
      className={cn(
        'h-9 sm:h-8',
        toolbar ? 'w-9 shrink-0 px-0 sm:w-8 lg:w-auto lg:px-3' : 'w-full'
      )}
    >
      <Icon
        className={cn(
          'h-4 w-4',
          spinning && 'animate-spin',
          done && 'text-success'
        )}
        aria-hidden="true"
      />
      <span className={cn(toolbar && 'sr-only lg:not-sr-only')}>{label}</span>
      {hint && <span className="sr-only">{hint}</span>}
    </Button>
  )
  if (!toolbar) return button
  return (
    <Tooltip>
      <TooltipTrigger asChild>{button}</TooltipTrigger>
      {/* Not where the name is already on the button. */}
      <TooltipContent className="lg:hidden">{label}</TooltipContent>
    </Tooltip>
  )
}
