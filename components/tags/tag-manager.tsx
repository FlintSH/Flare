'use client'

import { useState } from 'react'

import { ArrowRight, Loader2, Plus, Sparkles, Tag } from 'lucide-react'

import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'

import { apiRequest } from '@/lib/client/request'
import { allows } from '@/lib/permissions/actions'
import { TAG_NAME_MAX_LENGTH, TAG_RULE_MAX_LENGTH } from '@/lib/tags/schema'
import type { TagView } from '@/lib/tags/schema'

import { usePermissions } from '@/hooks/use-permissions'
import { useRequestLifetime } from '@/hooks/use-request-lifetime'
import { TAG_REQUEST_FAILED, useTags } from '@/hooks/use-tags'
import { useToast } from '@/hooks/use-toast'

type RuleSource = 'filename' | 'ocr'
type RequestLifetime = ReturnType<typeof useRequestLifetime>

function draftFor(tag: TagView | null) {
  return {
    name: tag?.name ?? '',
    automatic: !!tag?.ruleSource,
    source: (tag?.ruleSource || 'filename') as RuleSource,
    phrase: tag?.ruleText || '',
  }
}

// Busy and error handling shared by save, delete and apply.
async function runTagRequest(
  lifetime: RequestLifetime,
  setBusy: (busy: boolean) => void,
  setError: (error: string) => void,
  fallback: string,
  work: (signal: AbortSignal) => Promise<void>
) {
  const { signal } = lifetime.current
  if (signal.aborted) return
  setBusy(true)
  setError('')
  try {
    await work(signal)
  } catch (error) {
    if (!signal.aborted) {
      setError(error instanceof Error ? error.message : fallback)
    }
  }
  if (!signal.aborted) setBusy(false)
}

function saveTag(
  existing: TagView | null,
  draft: ReturnType<typeof draftFor>,
  signal: AbortSignal
) {
  return apiRequest(existing ? `/api/tags/${existing.id}` : '/api/tags', {
    method: existing ? 'PATCH' : 'POST',
    body: {
      name: draft.name.trim(),
      ruleSource: draft.automatic ? draft.source : null,
      ruleText: draft.automatic ? draft.phrase.trim() : null,
    },
    signal,
    fallback: TAG_REQUEST_FAILED,
  })
}

export function TagManager({
  open,
  onOpenChange,
  onDeleted,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onDeleted: (id: string) => void
}) {
  const lifetime = useRequestLifetime()
  const { user } = usePermissions()
  const { tags, loading, error: loadError, reload, changed } = useTags()
  const [editing, setEditing] = useState<TagView | 'new' | null>(null)
  const [busy, setBusy] = useState(false)
  const [search, setSearch] = useState('')
  const existing = editing && editing !== 'new' ? editing : null
  const close = (next: boolean) => {
    if (busy) return
    onOpenChange(next)
    if (!next) {
      setEditing(null)
      setSearch('')
    }
  }
  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {editing ? (existing ? 'Edit tag' : 'Create a tag') : 'Tags'}
          </DialogTitle>
          <DialogDescription>
            {editing
              ? 'Give related files a name to find them by.'
              : 'Your files stay together. Tags help you find a few.'}
          </DialogDescription>
        </DialogHeader>
        {editing ? (
          <TagEditor
            key={existing?.id ?? 'new'}
            existing={existing}
            lifetime={lifetime}
            busy={busy}
            setBusy={setBusy}
            canApply={allows(user, 'applyTagRule')}
            changed={changed}
            onDeleted={onDeleted}
            onDone={() => setEditing(null)}
          />
        ) : (
          <>
            <TagList
              tags={tags}
              loading={loading}
              loadError={!!loadError}
              onRetry={() => void reload()}
              search={search}
              onSearchChange={setSearch}
              onSelect={setEditing}
            />
            <DialogFooter>
              <Button variant="ghost" onClick={() => close(false)}>
                Done
              </Button>
              <Button onClick={() => setEditing('new')}>
                <Plus className="mr-2 h-4 w-4" />
                Create tag
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}

/** Mounted fresh for each tag, so the fields start from that tag. */
function TagEditor({
  existing,
  lifetime,
  busy,
  setBusy,
  canApply,
  changed,
  onDeleted,
  onDone,
}: {
  existing: TagView | null
  lifetime: RequestLifetime
  busy: boolean
  setBusy: (busy: boolean) => void
  canApply: boolean
  changed: () => unknown
  onDeleted: (id: string) => void
  onDone: () => void
}) {
  const { toast } = useToast()
  const [initial] = useState(() => draftFor(existing))
  const [name, setName] = useState(initial.name)
  const [automatic, setAutomatic] = useState(initial.automatic)
  const [source, setSource] = useState<RuleSource>(initial.source)
  const [phrase, setPhrase] = useState(initial.phrase)
  const [error, setError] = useState('')
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [confirmApply, setConfirmApply] = useState(false)
  const run = (
    fallback: string,
    work: (signal: AbortSignal) => Promise<void>
  ) => runTagRequest(lifetime, setBusy, setError, fallback, work)
  const save = () =>
    run('Couldn’t save this tag.', async (signal) => {
      await saveTag(existing, { name, automatic, source, phrase }, signal)
      if (signal.aborted) return
      void changed()
      onDone()
      toast({ title: existing ? 'Tag saved' : 'Tag created' })
    })
  const remove = (tag: TagView) =>
    run('Couldn’t delete this tag.', async (signal) => {
      await apiRequest(`/api/tags/${tag.id}`, {
        method: 'DELETE',
        signal,
        fallback: TAG_REQUEST_FAILED,
      })
      if (signal.aborted) return
      void changed()
      onDeleted(tag.id)
      onDone()
      toast({
        title: 'Tag deleted',
        description: 'Your files are still in your vault.',
      })
    })
  const apply = (tag: TagView) =>
    run('Couldn’t apply this rule.', async (signal) => {
      const result = await apiRequest<{ count: number }>(
        `/api/tags/${tag.id}/apply`,
        { method: 'POST', signal, fallback: TAG_REQUEST_FAILED }
      )
      if (signal.aborted) return
      void changed()
      setConfirmApply(false)
      toast({
        title: 'Rule applied',
        description: `${result.count} ${result.count === 1 ? 'file tagged' : 'files tagged'}. Tags you removed were left alone.`,
      })
    })
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        if (!busy) void save()
      }}
      className="space-y-5"
    >
      <div className="space-y-2">
        <Label htmlFor="tag-name">Name</Label>
        <Input
          id="tag-name"
          autoFocus
          maxLength={TAG_NAME_MAX_LENGTH}
          placeholder="e.g. Receipts, Work, Inspiration"
          value={name}
          onChange={(event) => setName(event.target.value)}
          disabled={busy}
          required
        />
      </div>
      <div className="rounded-xl border border-border/60">
        <div className="flex items-center justify-between gap-4 p-4">
          <div>
            <Label htmlFor="tag-automatic" className="flex items-center gap-2">
              <Sparkles className="h-4 w-4 text-muted-foreground" />
              Add automatically
            </Label>
            <p className="mt-1 text-xs leading-5 text-muted-foreground">
              Tag new uploads when they match a rule.
            </p>
          </div>
          <Switch
            id="tag-automatic"
            checked={automatic}
            onCheckedChange={setAutomatic}
            disabled={busy}
          />
        </div>
        {automatic && (
          <TagRuleFields
            source={source}
            onSourceChange={setSource}
            phrase={phrase}
            onPhraseChange={setPhrase}
            busy={busy}
          />
        )}
      </div>
      {existing && (
        <SavedRuleActions
          existing={existing}
          automatic={automatic}
          source={source}
          phrase={phrase}
          canApply={canApply}
          confirming={confirmApply}
          onConfirmingChange={setConfirmApply}
          onApply={() => void apply(existing)}
          busy={busy}
        />
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {confirmDelete && (
        <DeleteTagConfirm
          name={existing?.name}
          busy={busy}
          onDelete={() => {
            if (existing) void remove(existing)
          }}
          onCancel={() => setConfirmDelete(false)}
        />
      )}
      <DialogFooter className="border-t pt-4">
        {existing && (
          <Button
            type="button"
            variant="ghost"
            className="text-muted-foreground sm:mr-auto"
            disabled={busy}
            onClick={() => setConfirmDelete(true)}
          >
            Delete tag…
          </Button>
        )}
        <Button type="button" variant="ghost" onClick={onDone} disabled={busy}>
          Back
        </Button>
        <Button
          type="submit"
          disabled={busy || !name.trim() || (automatic && !phrase.trim())}
        >
          {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
          {existing ? 'Save tag' : 'Create tag'}
        </Button>
      </DialogFooter>
    </form>
  )
}

function SavedRuleActions({
  existing,
  automatic,
  source,
  phrase,
  canApply,
  confirming,
  onConfirmingChange,
  onApply,
  busy,
}: {
  existing: TagView
  automatic: boolean
  source: RuleSource
  phrase: string
  canApply: boolean
  confirming: boolean
  onConfirmingChange: (confirming: boolean) => void
  onApply: () => void
  busy: boolean
}) {
  if (!automatic) return null
  const ruleUnchanged =
    source === existing.ruleSource && phrase.trim() === existing.ruleText
  if (!ruleUnchanged) {
    return (
      <p className="text-xs text-muted-foreground">
        Save your rule first to apply it to existing files.
      </p>
    )
  }
  if (!canApply) return null
  return (
    <ApplyRuleControl
      confirming={confirming}
      onConfirmingChange={onConfirmingChange}
      onApply={onApply}
      busy={busy}
    />
  )
}

function TagRuleFields({
  source,
  onSourceChange,
  phrase,
  onPhraseChange,
  busy,
}: {
  source: RuleSource
  onSourceChange: (source: RuleSource) => void
  phrase: string
  onPhraseChange: (phrase: string) => void
  busy: boolean
}) {
  return (
    <div className="space-y-3 border-t border-border/60 p-4">
      <div className="flex items-center gap-3">
        <Select
          value={source}
          onValueChange={(value: RuleSource) => onSourceChange(value)}
          disabled={busy}
        >
          <SelectTrigger aria-label="Match against" className="w-44">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="filename">File name</SelectItem>
            <SelectItem value="ocr">Extracted text</SelectItem>
          </SelectContent>
        </Select>
        <span className="text-sm text-muted-foreground">contains</span>
      </div>
      <Input
        aria-label="Text to match"
        placeholder={
          source === 'filename' ? 'e.g. invoice' : 'e.g. payment received'
        }
        value={phrase}
        onChange={(event) => onPhraseChange(event.target.value)}
        maxLength={TAG_RULE_MAX_LENGTH}
        disabled={busy}
        required
      />
      <p className="text-xs leading-5 text-muted-foreground">
        {source === 'ocr'
          ? 'Looks for this phrase after Flare extracts text from an image. Automatic OCR must be enabled in Settings; you can also extract text from a file’s menu.'
          : 'Looks for this phrase anywhere in the uploaded file’s name.'}{' '}
        Capitalization doesn’t matter. You can always remove a tag.
      </p>
    </div>
  )
}

function ApplyRuleControl({
  confirming,
  onConfirmingChange,
  onApply,
  busy,
}: {
  confirming: boolean
  onConfirmingChange: (confirming: boolean) => void
  onApply: () => void
  busy: boolean
}) {
  return (
    <div className="space-y-2">
      {confirming ? (
        <div className="rounded-lg bg-muted/50 p-3 text-sm">
          <p>
            Also check existing files for this rule? Files keep their other
            tags, and tags you removed stay removed.
          </p>
          <div className="mt-3 flex gap-2">
            <Button type="button" size="sm" onClick={onApply} disabled={busy}>
              Apply to existing files
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => onConfirmingChange(false)}
              disabled={busy}
            >
              Cancel
            </Button>
          </div>
        </div>
      ) : (
        <Button
          type="button"
          variant="link"
          className="h-auto p-0 text-sm"
          disabled={busy}
          onClick={() => onConfirmingChange(true)}
        >
          Apply rule to existing files…
        </Button>
      )}
    </div>
  )
}

function DeleteTagConfirm({
  name,
  busy,
  onDelete,
  onCancel,
}: {
  name: string | undefined
  busy: boolean
  onDelete: () => void
  onCancel: () => void
}) {
  return (
    <div className="rounded-lg border border-destructive/30 p-3 text-sm">
      <p>
        Delete “{name}”? This removes the tag and its rule. Your files stay in
        your vault.
      </p>
      <div className="mt-3 flex gap-2">
        <Button
          type="button"
          size="sm"
          variant="destructive"
          disabled={busy}
          onClick={onDelete}
        >
          Delete tag
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={busy}
          onClick={onCancel}
        >
          Cancel
        </Button>
      </div>
    </div>
  )
}

function TagList({
  tags,
  loading,
  loadError,
  onRetry,
  search,
  onSearchChange,
  onSelect,
}: {
  tags: TagView[]
  loading: boolean
  loadError: boolean
  onRetry: () => void
  search: string
  onSearchChange: (search: string) => void
  onSelect: (tag: TagView) => void
}) {
  return (
    <>
      {tags.length > 5 && (
        <Input
          aria-label="Search tags"
          placeholder="Find a tag…"
          value={search}
          onChange={(event) => onSearchChange(event.target.value)}
        />
      )}
      <div className="max-h-[50vh] overflow-y-auto">
        <TagListBody
          tags={tags}
          loading={loading}
          loadError={loadError}
          onRetry={onRetry}
          search={search}
          onSelect={onSelect}
        />
      </div>
    </>
  )
}

function TagListBody({
  tags,
  loading,
  loadError,
  onRetry,
  search,
  onSelect,
}: {
  tags: TagView[]
  loading: boolean
  loadError: boolean
  onRetry: () => void
  search: string
  onSelect: (tag: TagView) => void
}) {
  if (loading) {
    return (
      <p className="py-6 text-center text-sm text-muted-foreground">
        Loading tags…
      </p>
    )
  }
  if (loadError) {
    return (
      <Button variant="outline" onClick={onRetry}>
        Retry loading tags
      </Button>
    )
  }
  if (!tags.length) {
    return (
      <div className="py-8 text-center">
        <Tag className="mx-auto mb-3 h-7 w-7 text-muted-foreground" />
        <p className="text-sm font-medium">
          A place for the things that belong together.
        </p>
        <p className="mx-auto mt-2 max-w-xs text-sm leading-6 text-muted-foreground">
          Try “Work” or “Receipts”. Add tags yourself, or let a simple rule do
          it for you.
        </p>
      </div>
    )
  }
  return (
    <div className="space-y-1">
      {tags
        .filter((tag) => tag.name.toLowerCase().includes(search.toLowerCase()))
        .map((tag) => (
          <button
            key={tag.id}
            onClick={() => onSelect(tag)}
            className="flex w-full items-center gap-3 rounded-lg px-3 py-3 text-left hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Tag className="h-4 w-4 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium">
                {tag.name}
              </span>
              <span className="mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground">
                {tag.fileCount} {tag.fileCount === 1 ? 'file' : 'files'}
                {tag.ruleSource && (
                  <>
                    <span>·</span>
                    <Sparkles className="h-3 w-3" />
                    Automatic
                  </>
                )}
              </span>
            </span>
            <ArrowRight className="h-4 w-4 text-muted-foreground" />
          </button>
        ))}
    </div>
  )
}
