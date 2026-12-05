import type { AccountFile, FileSettings } from '@/lib/files/manage'

/** "1 file", "6 files", kept on one line (a no-break space). */
export function countOf(value: number, noun: string) {
  return `${value.toLocaleString()} ${value === 1 ? noun : `${noun}s`}`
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

/** `KEEP` sends no visibility. */
export type VisibilityChoice = NonNullable<FileSettings['visibility']> | 'KEEP'

export interface FileSettingsForm {
  visibility: VisibilityChoice
  /** A new password; empty keeps the current one. */
  password: string
  removePassword: boolean
}

/**
 * Where the dialog starts. The list doesn't say which visibility a
 * password-protected file has, so its dialog starts from keeping it.
 */
export function fileSettingsForm(
  file: Pick<AccountFile, 'visibility'>
): FileSettingsForm {
  return {
    visibility: file.visibility === 'PROTECTED' ? 'KEEP' : file.visibility,
    password: '',
    removePassword: false,
  }
}

/** What saving the dialog sends: only what it changes. */
export function fileSettingsChanges(
  file: Pick<AccountFile, 'visibility'>,
  form: FileSettingsForm
): FileSettings {
  return {
    ...(form.visibility !== 'KEEP' && form.visibility !== file.visibility
      ? { visibility: form.visibility }
      : {}),
    ...(form.removePassword
      ? { password: null }
      : form.password
        ? { password: form.password }
        : {}),
  }
}
