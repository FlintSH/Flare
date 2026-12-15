'use client'

import { Download } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Progress } from '@/components/ui/progress'

import type { PreparedExport } from '@/lib/users/export-shared'
import { formatBytes } from '@/lib/utils/size'

import { exportDownloadUrl, useDataExport } from '@/hooks/use-data-export'

const count = new Intl.NumberFormat('en-US')
const plural = (value: number, one: string, many = `${one}s`) =>
  `${count.format(value)} ${value === 1 ? one : many}`
const until = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
})

function headline({ status, stage, waiting, retrying }: PreparedExport) {
  if (retrying) return 'Trying again…'
  if (waiting) return 'Waiting for other exports…'
  if (status === 'queued' || !stage) return 'Getting ready…'
  if (stage === 'finishing') return 'Finishing up…'
  return 'Adding your files'
}

/** By bytes, which tracks the time a large file takes; capped until it's ready. */
function percent(value: PreparedExport) {
  if (value.status === 'queued' || !value.stage) return 0
  if (value.stage === 'finishing') return 100
  const done = value.bytes
    ? value.bytesDone / value.bytes
    : value.files
      ? value.filesDone / value.files
      : 1
  return Math.min(99, Math.floor(done * 100))
}

function Preparing({
  value,
  recent,
  onCancel,
  pending,
  notice,
  blocked,
}: {
  value: PreparedExport
  recent: string[]
  onCancel: () => void
  pending: boolean
  notice: string | null
  /** The session or access is known to be gone, so nothing here can work. */
  blocked: boolean
}) {
  const progress = percent(value)
  const running = value.status === 'running' && value.stage !== null
  const footer = [
    running &&
      value.files > 0 &&
      `${count.format(Math.min(value.filesDone, value.files))} of ${plural(value.files, 'file')}`,
    notice ?? 'You can leave this page.',
  ].filter(Boolean)
  return (
    <div className="space-y-3 rounded-xl border bg-muted/30 p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <p className="text-sm font-medium" aria-live="polite">
          {headline(value)}
        </p>
        {running && value.bytes > 0 && (
          <p className="text-sm tabular-nums text-muted-foreground">
            {formatBytes(Math.min(value.bytesDone, value.bytes), 1)} of{' '}
            {formatBytes(value.bytes, 1)}
          </p>
        )}
      </div>
      <Progress value={progress} aria-label="Export progress" />
      {recent.length > 0 && (
        <ul className="space-y-1 text-sm" aria-label="Files being added">
          {recent.map((name, index) => (
            <li
              key={name}
              className="truncate animate-in fade-in-0 slide-in-from-top-1 duration-300 motion-reduce:animate-none"
              style={{ opacity: 1 - index * 0.25 }}
            >
              {name}
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <p className="text-sm tabular-nums text-muted-foreground">
          {footer.join(' · ')}
        </p>
        <Button
          variant="ghost"
          size="sm"
          className="ml-auto"
          onClick={onCancel}
          disabled={pending || blocked}
        >
          Cancel
        </Button>
      </div>
    </div>
  )
}

function Ready({
  value,
  onDelete,
  pending,
  notice,
  blocked,
}: {
  value: PreparedExport
  onDelete: () => void
  pending: boolean
  notice: string | null
  blocked: boolean
}) {
  const files = value.filesDone - value.skipped
  const details = [
    value.size !== null && formatBytes(value.size, 1),
    plural(files, 'file'),
    value.expiresAt &&
      // react-doctor-disable-next-line react-doctor/no-locale-format-in-render -- a ready export only renders after the browser's first check, never on the server
      `available until ${until.format(new Date(value.expiresAt))}`,
  ].filter(Boolean)
  return (
    <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border bg-muted/30 p-4">
      <div className="min-w-0 space-y-1">
        <p className="text-sm font-semibold">Your export is ready</p>
        <p className="text-pretty text-sm tabular-nums text-muted-foreground">
          {details.join(' · ').replace(/^./, (first) => first.toUpperCase())}
        </p>
        {value.skipped > 0 && (
          <p className="text-pretty text-sm text-warning">
            {plural(value.skipped, 'file')}{' '}
            {value.skipped === 1 ? 'was' : 'were'} missing from storage. See{' '}
            <code>skipped-files.txt</code> in the ZIP.
          </p>
        )}
        {notice && (
          <p className="text-pretty text-sm text-muted-foreground">{notice}</p>
        )}
      </div>
      <div className="ml-auto flex shrink-0 items-center gap-2">
        <Button
          variant="ghost"
          onClick={onDelete}
          disabled={pending || blocked}
        >
          Delete
        </Button>
        {blocked ? (
          <Button disabled>
            <Download aria-hidden />
            Download
          </Button>
        ) : (
          <Button asChild>
            <a href={exportDownloadUrl(value.id)} download>
              <Download aria-hidden />
              Download
            </a>
          </Button>
        )}
      </div>
    </div>
  )
}

export function ProfileExport() {
  const {
    export: value,
    recent,
    pending,
    notice,
    blocked,
    start,
    discard,
  } = useDataExport()

  if (value?.status === 'queued' || value?.status === 'running')
    return (
      <Preparing
        value={value}
        recent={recent}
        onCancel={discard}
        pending={pending}
        notice={notice}
        blocked={blocked}
      />
    )
  if (value?.status === 'ready')
    return (
      <Ready
        value={value}
        onDelete={discard}
        pending={pending}
        notice={notice}
        blocked={blocked}
      />
    )

  return (
    <div className="space-y-3">
      {notice && (
        <p className="text-pretty text-sm text-muted-foreground">{notice}</p>
      )}
      {value?.status === 'failed' && (
        <p className="text-pretty text-sm text-destructive" role="alert">
          {value.error}
        </p>
      )}
      <Button
        onClick={start}
        disabled={value === undefined || pending || blocked}
        variant="outline"
        className="w-full sm:w-auto"
      >
        {value?.status === 'failed' ? 'Try again' : 'Export all data'}
      </Button>
    </div>
  )
}
