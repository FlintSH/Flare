'use client'

import { useEffect, useMemo, useRef, useState } from 'react'

import { FileType } from '@/types/components/file'

import { ExpiryRow } from '@/components/file/sheet/expiry-row'
import { expirySummary } from '@/components/file/sheet/row-helpers'
import { Row, rowTextClassName } from '@/components/file/sheet/rows'
import { FolderPicker } from '@/components/folders/folder-picker'
import { TagPicker } from '@/components/tags/tag-picker'
import { Button } from '@/components/ui/button'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'

import { apiRequest } from '@/lib/client/request'
import { folderPath } from '@/lib/folders/navigation'
import { libraryHref } from '@/lib/library/contract'
import Link from '@/lib/router/link'
import { cn } from '@/lib/utils'

import { useFolders } from '@/hooks/use-folders'

import type { Run } from './file-sheet'

export function FileExpiryRow({
  file,
  busy,
  run,
}: {
  file: FileType
  busy: string | null
  run: Run
}) {
  // One Date per value: the date dialog resets to it whenever it changes.
  const expires = useMemo(
    () => (file.expiresAt ? new Date(file.expiresAt) : null),
    [file.expiresAt]
  )
  const outcome = file.expiryAction ?? 'DELETE'
  return (
    <ExpiryRow
      expires={expires}
      outcome={outcome}
      pending={expires !== null}
      summary={expirySummary(expires, outcome)}
      saving={busy === 'expiry'}
      locked={!!busy}
      save={(at, action) =>
        run(
          'expiry',
          async () => {
            await apiRequest(`/api/files/${file.id}/expiry`, {
              ...(at
                ? { body: { expiresAt: at.toISOString(), action } }
                : { method: 'DELETE' }),
              fallback: 'Try again.',
            })
            return at
              ? {
                  expiresAt: at.toISOString(),
                  expiryAction: action as FileType['expiryAction'],
                }
              : { expiresAt: null }
          },
          at ? 'Expiration set' : 'It no longer expires'
        )
      }
    />
  )
}

export function FolderRow({
  file,
  busy,
  canMove,
  run,
}: {
  file: FileType
  busy: string | null
  canMove: boolean
  run: Run
}) {
  const { folders } = useFolders()
  const [choosing, setChoosing] = useState(false)
  const folder = folders.find(({ id }) => id === file.folderId)
  // A folder made in the list is chosen before this row hears of it, so the
  // toast reads its name from the folders as they are once the move saved.
  const listed = useRef(folders)
  useEffect(() => {
    listed.current = folders
  }, [folders])
  const move = (folderId: string | null) => {
    setChoosing(false)
    if (folderId === (file.folderId ?? null)) return
    void run(
      'move',
      async () => {
        await apiRequest('/api/files/folders', {
          body: { fileIds: [file.id], folderId },
          fallback: 'Try again.',
        })
        return { folderId }
      },
      () =>
        folderId
          ? `Moved to ${
              listed.current.some(({ id }) => id === folderId)
                ? folderPath(listed.current, folderId)
                : 'the folder'
            }`
          : 'Moved to Unfiled'
    )
  }
  return (
    <Row label="Folder" busy={busy === 'move'}>
      <div className={cn(rowTextClassName, 'gap-1')}>
        <Link
          href={libraryHref({ folder: file.folderId ?? 'unfiled' })}
          className="flex-1 truncate underline-offset-4 hover:underline"
        >
          {folder?.name ?? 'Unfiled'}
        </Link>
        {canMove && (
          <Popover
            open={choosing}
            // Not while its own move saves: the list would offer a second.
            onOpenChange={(open) => setChoosing(open && busy !== 'move')}
          >
            <PopoverTrigger asChild>
              <Button
                variant="ghost"
                size="sm"
                className="h-8"
                // Its own move leaves it able to take focus: the list
                // closes onto it, so the keys stay in the sheet.
                disabled={!!busy && busy !== 'move'}
                aria-disabled={busy === 'move' || undefined}
              >
                Move
              </Button>
            </PopoverTrigger>
            {/* Inside the sheet, where the list scrolls and takes the keys. */}
            <PopoverContent
              inDialog
              align="end"
              className="w-72 max-w-[calc(100vw-2rem)] p-2"
            >
              {/* The list the selection's Move has: a folder that isn't
                  there yet is made in it, and the file moves into it. */}
              <FolderPicker value={file.folderId ?? null} onChange={move} />
            </PopoverContent>
          </Popover>
        )}
      </div>
    </Row>
  )
}

export function TagsRow({
  file,
  busy,
  canEdit,
  run,
}: {
  file: FileType
  busy: string | null
  canEdit: boolean
  run: Run
}) {
  const fileTags = file.tags ?? []
  const retag = async (
    tag: { id: string; name: string },
    action: 'add' | 'remove'
  ) => {
    // The list says what it added or removed, and shows a failure under its
    // field, as it does for a selection: no toast as well.
    const saved = await run(
      'tags',
      async () => {
        await apiRequest('/api/files/tags', {
          method: 'PATCH',
          body: { fileIds: [file.id], tagId: tag.id, action },
          fallback: 'Try again.',
        })
        // The file's tags as they now are, shown before the reload.
        return {
          tags:
            action === 'remove'
              ? fileTags.filter(({ id }) => id !== tag.id)
              : fileTags.some(({ id }) => id === tag.id)
                ? fileTags
                : [...fileTags, { id: tag.id, name: tag.name }],
        }
      },
      null
    )
    // Another change to this file was still saving.
    if (saved === undefined) throw new Error('Try again.')
  }
  return (
    <Row label="Tags" busy={busy === 'tags'}>
      <div className={cn(rowTextClassName, 'flex-wrap gap-1.5')}>
        {fileTags.length ? (
          fileTags.map((tag) => (
            <Link
              key={tag.id}
              href={libraryHref({ tag: tag.id })}
              className="rounded-md border border-border/60 bg-muted/70 px-1.5 py-0.5 text-xs hover:bg-muted"
            >
              {tag.name}
            </Link>
          ))
        ) : (
          <span className="text-muted-foreground">None</span>
        )}
        {canEdit && (
          <Popover>
            <PopoverTrigger asChild>
              <Button
                variant="ghost"
                size="sm"
                className="ml-auto h-8"
                // A tag saving from the list leaves its button as it is.
                disabled={!!busy && busy !== 'tags'}
              >
                {fileTags.length ? 'Edit' : 'Add'}
              </Button>
            </PopoverTrigger>
            <PopoverContent
              inDialog
              align="end"
              className="w-72 max-w-[calc(100vw-2rem)] p-2"
            >
              {/* The list the selection's Edit tags has: a name that isn't a
                  tag yet is created and added to the file with Enter. */}
              <TagPicker
                value={fileTags.map(({ id }) => id)}
                onToggle={retag}
              />
            </PopoverContent>
          </Popover>
        )}
      </div>
    </Row>
  )
}
