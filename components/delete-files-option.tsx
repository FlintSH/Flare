'use client'

import { useState } from 'react'

import { allows } from '@/lib/permissions/actions'

import { usePermissions } from '@/hooks/use-permissions'

export function useDeleteFilesOption(
  kind: 'folder' | 'tag',
  count: number,
  busy: boolean
) {
  const { user } = usePermissions()
  const [confirmed, setConfirmed] = useState<number>()
  const available = allows(user, 'deleteFiles') && count > 0
  const deleting = available && confirmed === count
  const option = available && (
    <label className="flex items-start gap-2 text-sm">
      <input
        type="checkbox"
        className="mt-1 accent-destructive"
        disabled={busy}
        checked={deleting}
        onChange={(event) =>
          setConfirmed(event.target.checked ? count : undefined)
        }
      />
      <span>
        Also permanently delete {count.toLocaleString()}{' '}
        {count === 1 ? 'file' : 'files'}{' '}
        {kind === 'folder' ? 'directly in this folder' : 'with this tag'}
        {deleting && (
          <span className="mt-1 block text-muted-foreground">
            {kind === 'tag'
              ? 'This includes files in folders or with other tags. '
              : ''}
            File links will stop working. This can’t be undone.
          </span>
        )}
      </span>
    </label>
  )
  return { option, deleting, query: deleting ? `?deleteFiles=${count}` : '' }
}
