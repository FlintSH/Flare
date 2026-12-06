'use client'

import { useCallback, useEffect, useRef, useState } from 'react'

import { ArrowDownToLine, Loader2 } from 'lucide-react'

import {
  type CheckerTone,
  checkerClassName,
  checkerToneFor,
} from '@/components/file/checker-tone'
import { ExpandImageButton } from '@/components/file/viewer/components/expand-image-button'
import { AudioPlayer } from '@/components/media/audio-player'
import { VideoPlayer } from '@/components/media/video-player'
import { Button } from '@/components/ui/button'

import { ARCHIVE_ISSUE_MESSAGES } from '@/lib/archives/shared'
import { readPreviewBytes } from '@/lib/client/preview-bytes'
import { refusal, retryable } from '@/lib/client/request'
import { formatBytes } from '@/lib/utils'

import {
  type ArchiveFileRef,
  type ArchiveRow,
  type ArchiveSource,
  IMAGE_PREVIEW_BYTES,
  TEXT_PREVIEW_BYTES,
  archiveEntryHref,
  archiveEntryName,
  archiveErrorMessage,
  archivePreviewKind,
} from './archive-utils'

function Waiting({ label }: { label: string }) {
  return (
    <p
      role="status"
      className="flex items-center gap-2 text-sm text-muted-foreground"
    >
      <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
      {label}
    </p>
  )
}

function Unavailable({ children }: { children: React.ReactNode }) {
  return <p className="text-sm text-muted-foreground">{children}</p>
}

function ImagePreview({
  src,
  name,
  size,
  onExpand,
}: {
  src: string
  name: string
  size: number
  onExpand?: () => void
}) {
  const [requested, setRequested] = useState(size <= IMAGE_PREVIEW_BYTES)
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading')
  const [tone, setTone] = useState<CheckerTone>(null)
  if (!requested)
    return (
      <div className="space-y-3">
        <Unavailable>
          This image is {formatBytes(size)}. Large images can be slow to open.
        </Unavailable>
        <Button size="sm" variant="outline" onClick={() => setRequested(true)}>
          Load preview
        </Button>
      </div>
    )
  if (state === 'failed')
    return (
      <Unavailable>
        Your browser couldn’t display this image. Download the entry to open it.
      </Unavailable>
    )
  return (
    <div className="relative flex min-h-40 items-center justify-center">
      {state === 'loading' && (
        <div className="absolute inset-0 flex items-center justify-center">
          <Waiting label="Loading image…" />
        </div>
      )}
      <div className="relative max-w-full">
        {/* The server sends inline image bytes only after checking their signature. */}
        <img
          src={src}
          alt={`Preview of ${name}`}
          decoding="async"
          onLoad={(event) => {
            setTone(checkerToneFor(event.currentTarget))
            setState('ready')
          }}
          onError={() => setState('failed')}
          className={
            state === 'ready'
              ? `${checkerClassName(tone)} block max-h-80 max-w-full rounded-lg object-contain`
              : 'h-0 w-0 opacity-0'
          }
        />
        {state === 'ready' && onExpand && (
          <ExpandImageButton onClick={onExpand} aria-label={`Expand ${name}`} />
        )}
      </div>
    </div>
  )
}

function MediaPreview({
  src,
  name,
  kind,
}: {
  src: string
  name: string
  kind: 'video' | 'audio'
}) {
  const [failed, setFailed] = useState(false)
  if (failed)
    return (
      <Unavailable>
        Your browser can’t play this file. Download the entry to open it on your
        device.
      </Unavailable>
    )
  // Range requests let the browser stream and seek without the whole member.
  return kind === 'video' ? (
    <VideoPlayer
      src={src}
      name={name}
      onError={() => setFailed(true)}
      className="max-h-80 rounded-lg"
    />
  ) : (
    <AudioPlayer src={src} name={name} onError={() => setFailed(true)} />
  )
}

/**
 * Cancels the previous read, so only the latest one updates the preview.
 * Each read also ends with the preview (`mounted`).
 */
function replaceController(
  ref: { current: AbortController | null },
  mounted: AbortSignal | undefined
) {
  ref.current?.abort()
  const current = new AbortController()
  mounted?.addEventListener('abort', () => current.abort(), { once: true })
  ref.current = current
  return current
}

async function fetchTextChunk(
  src: string,
  offset: number,
  signal: AbortSignal
) {
  const response = await fetch(src, {
    cache: 'no-store',
    signal,
    headers: {
      Range: `bytes=${offset}-${offset + TEXT_PREVIEW_BYTES - 1}`,
    },
  })
  if (!response.ok)
    throw await refusal(
      response,
      'This entry could not be loaded. Please try again.'
    )
  const { bytes } = await readPreviewBytes(response, TEXT_PREVIEW_BYTES)
  return bytes
}

function TextPreview({ src, size }: { src: string; size: number }) {
  const [text, setText] = useState('')
  const [loaded, setLoaded] = useState(0)
  const [state, setState] = useState<
    'loading' | 'more' | 'ready' | 'binary' | 'failed'
  >('loading')
  const [error, setError] = useState<{ message: string; retry: boolean }>()
  const decoder = useRef<TextDecoder | null>(null)
  const controller = useRef<AbortController | null>(null)
  const mounted = useRef<AbortController | null>(null)
  // An empty entry has nothing to fetch.
  const shown = size ? state : 'ready'

  const read = useCallback(
    async (offset: number, current: AbortController) => {
      try {
        const bytes = await fetchTextChunk(src, offset, current.signal)
        if (current.signal.aborted) return
        if (!offset && bytes.subarray(0, 8000).includes(0)) {
          setState('binary')
          return
        }
        const end = offset + bytes.length
        if (!decoder.current) decoder.current = new TextDecoder()
        const chunk = decoder.current.decode(bytes, { stream: end < size })
        setText((previous) => (offset ? previous + chunk : chunk))
        setLoaded(end)
        setState('ready')
      } catch (cause) {
        if (current.signal.aborted) return
        setError({
          message: archiveErrorMessage(cause),
          // Damaged or unsupported entries fail the same way every time.
          retry: retryable(cause),
        })
        setState('failed')
      }
    },
    [src, size]
  )

  const load = (offset: number) => {
    const current = replaceController(controller, mounted.current?.signal)
    setState(offset ? 'more' : 'loading')
    setError(undefined)
    void read(offset, current)
  }

  // The parent keys this by entry, so the first chunk loads once per mount.
  useEffect(() => {
    if (!size) return
    const alive = new AbortController()
    mounted.current = alive
    decoder.current = new TextDecoder()
    void read(0, replaceController(controller, alive.signal))
    return () => alive.abort()
  }, [read, size])

  if (shown === 'loading') return <Waiting label="Loading preview…" />
  if (shown === 'binary')
    return (
      <Unavailable>
        This file looks like binary data, so it isn’t shown as text. Download
        the entry to open it.
      </Unavailable>
    )
  return (
    <div className="space-y-3">
      {(loaded > 0 || shown !== 'failed') && (
        <pre
          className="max-h-80 overflow-auto glass-inset whitespace-pre-wrap break-words rounded-lg p-3 font-mono text-xs leading-relaxed"
          aria-label="Entry text"
        >
          {text || (loaded ? '' : '(Empty file)')}
        </pre>
      )}
      {shown === 'failed' ? (
        <div className="space-y-3">
          <p role="alert" className="break-words text-sm text-destructive">
            {error?.message}
          </p>
          {error?.retry && (
            <Button size="sm" variant="outline" onClick={() => load(loaded)}>
              Retry preview
            </Button>
          )}
        </div>
      ) : (
        loaded < size && (
          <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-muted-foreground">
            <span>
              Showing the first {formatBytes(loaded)} of {formatBytes(size)}.
            </span>
            <Button
              size="sm"
              variant="outline"
              disabled={shown === 'more'}
              onClick={() => load(loaded)}
            >
              {shown === 'more' && (
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              )}
              Load more
            </Button>
          </div>
        )
      )}
    </div>
  )
}

export function ArchiveEntryPreview({
  file,
  source,
  entry,
  onExpandImage,
}: {
  file: ArchiveFileRef
  source: ArchiveSource
  entry: ArchiveRow & { position: number }
  onExpandImage?: () => void
}) {
  const name = archiveEntryName(entry.path)
  const folder = entry.path.includes('/')
    ? entry.path.slice(0, entry.path.lastIndexOf('/'))
    : ''
  const kind = entry.issue ? null : archivePreviewKind(entry.path)?.type
  const inline = archiveEntryHref(file.id, source, entry.position, {
    inline: true,
  })
  const download = archiveEntryHref(file.id, source, entry.position)

  return (
    <section
      className="flex min-w-0 flex-col glass-inset rounded-xl border"
      aria-label="Entry preview"
    >
      <div className="flex flex-col items-start gap-3 border-b p-4 sm:flex-row sm:justify-between">
        <div className="min-w-0 flex-1">
          <h3 className="break-words text-sm font-medium">{name}</h3>
          <p className="mt-1 break-words text-xs text-muted-foreground">
            {folder ? `${folder} · ` : ''}
            {formatBytes(entry.size)}
          </p>
        </div>
        {!entry.issue && (
          <Button variant="outline" size="sm" asChild>
            <a href={download} download={name}>
              <ArrowDownToLine className="h-4 w-4" aria-hidden="true" />
              Download entry
            </a>
          </Button>
        )}
      </div>
      <div className="min-h-40 min-w-0 p-4">
        {entry.issue ? (
          <Unavailable>{ARCHIVE_ISSUE_MESSAGES[entry.issue]}</Unavailable>
        ) : kind === 'image' ? (
          <ImagePreview
            src={inline}
            name={name}
            size={entry.size}
            onExpand={onExpandImage}
          />
        ) : kind === 'video' || kind === 'audio' ? (
          <MediaPreview src={inline} name={name} kind={kind} />
        ) : kind === 'text' ? (
          <TextPreview key={download} src={download} size={entry.size} />
        ) : (
          <Unavailable>
            Preview isn’t available for this file type. Download the entry to
            open it on your device.
          </Unavailable>
        )}
      </div>
    </section>
  )
}
