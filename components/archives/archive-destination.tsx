'use client'

import { Inbox } from 'lucide-react'

import { FolderOption } from '@/components/folders/folder-option'
import {
  FolderPicker,
  type FolderPickerProps,
} from '@/components/folders/folder-picker'

import { useFolders } from '@/hooks/use-folders'

/**
 * Where an archive or what is extracted from it is saved: the folder list
 * the Move dialog uses, so a folder that doesn't exist yet can be made here.
 */
export function ArchiveDestination({
  value,
  onChange,
  disabled,
  allowFolders,
  onCreating,
}: {
  value: string | null
  onChange: (id: string | null) => void
  disabled: boolean
  allowFolders: boolean
  /** What the list is doing with a new folder, which saving waits for. */
  onCreating?: FolderPickerProps['onCreating']
}) {
  const { folders, loading, error } = useFolders()

  return (
    <fieldset className="min-w-0 space-y-3" disabled={disabled}>
      <legend className="text-sm font-medium">Save to</legend>
      {allowFolders ? (
        <FolderPicker
          label="Destination folder"
          // Extract has a “New folder name” of its own, for what it unpacks.
          newFolderLabel="New destination folder name"
          framed
          // A new folder goes inside the one chosen, so a path can be built.
          nest
          value={value}
          onChange={onChange}
          disabled={disabled}
          onCreating={onCreating}
          // Short enough to leave half a row showing when it scrolls.
          listClassName="max-h-36"
        />
      ) : (
        <>
          <div
            role="group"
            aria-label="Destination folder"
            className="rounded-xl border p-1"
          >
            <FolderOption
              icon={<Inbox aria-hidden="true" />}
              label="Unfiled"
              selected={value === null}
              onSelect={() => onChange(null)}
            />
          </div>
          <p className="text-xs text-muted-foreground">
            You can save to Unfiled. Saving inside a folder requires permission
            to manage folders.
          </p>
        </>
      )}
      {value && !loading && !error && (
        <MissingFolderAlert
          missing={!folders.some((folder) => folder.id === value)}
        />
      )}
    </fieldset>
  )
}

function MissingFolderAlert({ missing }: { missing: boolean }) {
  if (!missing) return null
  return (
    <p role="alert" className="text-sm text-destructive">
      This folder is no longer available. Choose another destination.
    </p>
  )
}
