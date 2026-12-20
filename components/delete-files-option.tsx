'use client'

import { useState } from 'react'

import { allows } from '@/lib/permissions/actions'

import { usePermissions } from '@/hooks/use-permissions'

export function useDeleteFilesOption(
  kind: 'folder' | 'tag',
  count: number,
  busy: boolean,
  subfolders = 0
) {
  const { user } = usePermissions()
  const [confirmed, setConfirmed] = useState<string>()
  const available = allows(user, 'deleteFiles') && (count > 0 || subfolders > 0)
  const confirmation =
    `?deleteFiles=${count}` +
    (kind === 'folder' ? `&deleteSubfolders=${subfolders}` : '')
  const deleting = available && confirmed === confirmation
  const option = available && (
    <label className="flex items-start gap-2 text-sm">
      <input
        type="checkbox"
        className="mt-1 accent-destructive"
        disabled={busy}
        checked={deleting}
        onChange={(event) =>
          setConfirmed(event.target.checked ? confirmation : undefined)
        }
      />
      <span>
        Also permanently delete{' '}
        {[
          subfolders
            ? `${subfolders.toLocaleString()} ${subfolders === 1 ? 'subfolder' : 'subfolders'}`
            : '',
          count
            ? `${count.toLocaleString()} ${count === 1 ? 'file' : 'files'}`
            : '',
        ]
          .filter(Boolean)
          .join(' and ')}
        {kind === 'tag' ? ' with this tag' : ''}
        {deleting && (
          <span className="mt-1 block text-muted-foreground">
            {kind === 'tag'
              ? 'This includes files in folders or with other tags. File links will stop working.'
              : 'All contents and share links will be removed.'}{' '}
            This can’t be undone.
          </span>
        )}
      </span>
    </label>
  )
  return { option, deleting, query: deleting ? confirmation : '' }
}
