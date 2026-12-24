import type { AccountFile, FileSettings } from '@/lib/files/manage'

/** What to call an account, also one stored without a name. */
export function accountName(user: { name: string | null }) {
  return user.name || 'Unnamed account'
}

/** "1 file", "6 files", kept on one line (a no-break space). */
export function countOf(value: number, noun: string) {
  return `${value.toLocaleString('en-US')} ${value === 1 ? noun : `${noun}s`}`
}

export function getPaginationRange(
  currentPage: number,
  totalPages: number,
  maxVisible: number = 5
) {
  if (totalPages <= maxVisible) {
    return Array.from({ length: totalPages }, (_, i) => i + 1)
  }

  let start = Math.max(currentPage - Math.floor(maxVisible / 2), 1)
  let end = start + maxVisible - 1

  if (end > totalPages) {
    end = totalPages
    start = Math.max(end - maxVisible + 1, 1)
  }

  return Array.from({ length: end - start + 1 }, (_, i) => start + i)
}

/** A file's access as stored: who can open it, and whether a password is asked. */
export interface StoredFileAccess {
  visibility: NonNullable<FileSettings['visibility']>
  hasPassword: boolean
}

/** A file's access as far as the moderation list says it. */
export interface FileAccess {
  /** Null while unknown: the list doesn't say it for a file with a password. */
  visibility: StoredFileAccess['visibility'] | null
  hasPassword: boolean
}

/**
 * Where the file settings dialog starts. A password-protected file is listed
 * as `PROTECTED`, without its stored visibility; a save answers with it.
 */
export function fileAccess(file: Pick<AccountFile, 'visibility'>): FileAccess {
  return file.visibility === 'PROTECTED'
    ? { visibility: null, hasPassword: true }
    : { visibility: file.visibility, hasPassword: false }
}
