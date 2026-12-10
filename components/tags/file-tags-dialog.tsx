'use client'

import { useState } from 'react'

import type { FileType } from '@/types/components/file'
import { Loader2 } from 'lucide-react'

import { TagPicker } from '@/components/tags/tag-picker'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'

import type { TagView } from '@/lib/tags/schema'

import {
  type FileTagMembership,
  useFileTagMemberships,
} from '@/hooks/use-file-tag-memberships'
import { useRequestLifetime } from '@/hooks/use-request-lifetime'
import { useTags } from '@/hooks/use-tags'

/** How many of the files carry each tag. */
function tagCounts(files: FileTagMembership[] | null) {
  const counts = new Map<string, number>()
  for (const file of files ?? [])
    for (const tag of file.tags ?? [])
      counts.set(tag.id, (counts.get(tag.id) ?? 0) + 1)
  return counts
}

/** Each change is additive/removing, so bulk edits preserve every other tag. */
export function FileTagsDialog({
  files,
  onClose,
  onChanged,
}: {
  files: FileType[]
  onClose: () => void
  onChanged: (files: FileType[]) => void
}) {
  const lifetime = useRequestLifetime()
  const { changed } = useTags()
  const memberships = useFileTagMemberships(files.map((file) => file.id))
  const [busy, setBusy] = useState(false)
  const currentFiles = memberships.files
  const total = currentFiles?.length ?? 0
  const counts = tagCounts(currentFiles)
  const update = async (
    tag: Pick<TagView, 'id' | 'name'>,
    action: 'add' | 'remove'
  ) => {
    const { signal } = lifetime.current
    if (signal.aborted) return
    const updated = await memberships.update(tag, action)
    if (!updated || signal.aborted) return
    const freshTags = new Map(updated.map((file) => [file.id, file.tags]))
    onChanged(
      files.map((file) => ({
        ...file,
        tags: freshTags.get(file.id) ?? [],
      }))
    )
    void changed()
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose()
      }}
    >
      {/* The same width as the other file dialogs. */}
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            {files.length === 1 ? 'Edit tags' : `Tag ${files.length} files`}
          </DialogTitle>
          <DialogDescription className="break-words">
            <TagsDialogDescription files={files} />
          </DialogDescription>
        </DialogHeader>
        <TagPicker
          className="space-y-5"
          // Ticked on every file; a dash where only some have it.
          value={[...counts.keys()]}
          partial={[...counts].flatMap(([id, count]) =>
            count < total ? [id] : []
          )}
          detail={(tag) => {
            const count = counts.get(tag.id) ?? 0
            if (total < 2 || !count) return null
            return count === total ? 'All' : `${count} of ${total}`
          }}
          onToggle={update}
          onBusyChange={setBusy}
          ready={!!currentFiles}
          notice={
            <MembershipNotices
              loading={memberships.loading}
              error={memberships.error}
              onRetry={memberships.reload}
            />
          }
        />
        <DialogFooter>
          <span className="order-1 flex flex-1 items-center text-xs text-muted-foreground sm:order-none">
            <FooterStatus busy={busy} />
          </span>
          <Button onClick={onClose} disabled={busy}>
            Done
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function TagsDialogDescription({ files }: { files: FileType[] }) {
  return files.length === 1
    ? files[0].name
    : 'Other tags on these files stay as they are.'
}

function MembershipNotices({
  loading,
  error,
  onRetry,
}: {
  loading: boolean
  error: string | null | undefined
  onRetry: () => void
}) {
  return (
    <>
      {loading && (
        <p role="status" className="p-3 text-sm text-muted-foreground">
          Loading file tags…
        </p>
      )}
      {error && (
        <div className="space-y-2 p-2">
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
          <Button variant="outline" onClick={onRetry}>
            Retry loading file tags
          </Button>
        </div>
      )}
    </>
  )
}

function FooterStatus({ busy }: { busy: boolean }) {
  if (!busy) return 'Tags are not shown on public file pages.'
  return (
    <>
      <Loader2 className="mr-1 h-3 w-3 animate-spin" />
      Saving…
    </>
  )
}
