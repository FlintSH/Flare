/**
 * Browser-safe parts of data exports: how long a finished one is kept, and
 * what the export page is told about one.
 */

export const EXPORT_LIFETIME_DEFAULT_HOURS = 72
export const EXPORT_LIFETIME_MAX_HOURS = 720

/** The lifetimes Settings offers. The API accepts any whole hour in range. */
export const EXPORT_LIFETIME_CHOICES = [
  { hours: 1, label: '1 hour' },
  { hours: 24, label: '1 day' },
  { hours: 72, label: '3 days' },
  { hours: 168, label: '7 days' },
  { hours: 720, label: '30 days' },
] as const

export type ExportStatus = 'queued' | 'running' | 'ready' | 'failed'
export type ExportStage = 'files' | 'finishing'

/** One account's data export, as `/api/profile/export/prepared` answers it. */
export type PreparedExport = {
  id: string
  status: ExportStatus
  /** Queued behind other accounts' exports. */
  waiting: boolean
  /** Queued again after a run that failed or stopped. */
  retrying: boolean
  /** What a running export is writing; null otherwise and while it starts. */
  stage: ExportStage | null
  files: number
  filesDone: number
  /** Bytes of stored files, from the sizes Flare recorded. */
  bytes: number
  bytesDone: number
  /** The name of the file being added, without its folder. */
  current: string | null
  /** Files storage could not open, listed in skipped-files.txt. */
  skipped: number
  /** Bytes of the finished ZIP. */
  size: number | null
  createdAt: string
  finishedAt: string | null
  expiresAt: string | null
  error: string | null
}

export const isActiveExport = (
  value: Pick<PreparedExport, 'status'> | null | undefined
) => value?.status === 'queued' || value?.status === 'running'
