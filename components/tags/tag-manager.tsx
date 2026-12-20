'use client'

import { useState } from 'react'

import { ArrowRight, Loader2, Plus, Sparkles, Tag } from 'lucide-react'

import { useDeleteFilesOption } from '@/components/delete-files-option'
import {
  type RuleSource,
  deleteTagQuestion,
  ruleAppliedToast,
  ruleOfferLine,
  savesNewRule,
} from '@/components/tags/tag-rules'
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
import { useUsedBy } from '@/hooks/use-saved-uses'
import { TAG_REQUEST_FAILED, useTags } from '@/hooks/use-tags'
import { useToast } from '@/hooks/use-toast'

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
  return apiRequest<TagView>(
    existing ? `/api/tags/${existing.id}` : '/api/tags',
    {
      method: existing ? 'PATCH' : 'POST',
      body: {
        name: draft.name.trim(),
        ruleSource: draft.automatic ? draft.source : null,
        ruleText: draft.automatic ? draft.phrase.trim() : null,
      },
      signal,
      fallback: TAG_REQUEST_FAILED,
    }
  )
}

/** Tags the files already uploaded that match the tag's rule. */
function applyRule(tag: TagView, signal: AbortSignal) {
  return apiRequest<{ count: number }>(`/api/tags/${tag.id}/apply`, {
    method: 'POST',
    signal,
    fallback: TAG_REQUEST_FAILED,
  })
}

/** A tag whose rule was just saved, offered to the files already uploaded. */
type RuleOffer = { tag: TagView; created: boolean }

/** The tag in the form: one that exists, or `new`. Null shows the list. */
type Editing = TagView | 'new' | null

export function TagManager({
  open,
  onOpenChange,
  onDeleted,
  startNew = false,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onDeleted: (id: string) => void
  /**
   * Opens on the new-tag form rather than the list, as search's New tag
   * does. It is then a dialog for that one tag: saving or cancelling closes
   * it.
   */
  startNew?: boolean
}) {
  // Outlives the form and the offer, which take turns in the dialog.
  const lifetime = useRequestLifetime()
  const { changed } = useTags()
  const [editing, setEditing] = useState<Editing>(startNew ? 'new' : null)
  const [offer, setOffer] = useState<RuleOffer | null>(null)
  const [busy, setBusy] = useState(false)
  const [search, setSearch] = useState('')
  // Each time it opens it starts over: on the list, or on the form. What it
  // showed stays until then, so nothing changes under a dialog on its way out.
  const [wasOpen, setWasOpen] = useState(open)
  if (wasOpen !== open) {
    setWasOpen(open)
    if (open) {
      setEditing(startNew ? 'new' : null)
      setOffer(null)
      setSearch('')
    }
  }
  /** The form or the offer is finished with: back to the list, or closed. */
  const leave = () => {
    if (startNew) return onOpenChange(false)
    setEditing(null)
    setOffer(null)
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!busy) onOpenChange(next)
      }}
    >
      <DialogContent
        className="max-w-lg"
        // The tag form's fields say what they do; the list and the offer
        // have a line under their title.
        {...(editing && !offer ? { 'aria-describedby': undefined } : {})}
      >
        <ManagerHeading offer={offer} editing={editing} />
        <ManagerBody
          offer={offer}
          editing={editing}
          lifetime={lifetime}
          busy={busy}
          setBusy={setBusy}
          changed={changed}
          search={search}
          onSearchChange={setSearch}
          onSelect={setEditing}
          onDeleted={onDeleted}
          onOffer={setOffer}
          leaveLabel={startNew ? 'Cancel' : 'Back'}
          onLeave={leave}
          onDone={() => onOpenChange(false)}
        />
      </DialogContent>
    </Dialog>
  )
}

/** The active step inside the dialog: the rule offer, the tag form, or the list. */
function ManagerBody({
  offer,
  editing,
  lifetime,
  busy,
  setBusy,
  changed,
  search,
  onSearchChange,
  onSelect,
  onDeleted,
  onOffer,
  leaveLabel,
  onLeave,
  onDone,
}: {
  offer: RuleOffer | null
  editing: Editing
  lifetime: RequestLifetime
  busy: boolean
  setBusy: (busy: boolean) => void
  changed: () => unknown
  search: string
  onSearchChange: (search: string) => void
  onSelect: (tag: TagView | 'new') => void
  onDeleted: (id: string) => void
  onOffer: (offer: RuleOffer) => void
  leaveLabel: string
  onLeave: () => void
  onDone: () => void
}) {
  if (offer)
    return (
      <RuleOfferActions
        offer={offer}
        lifetime={lifetime}
        busy={busy}
        setBusy={setBusy}
        changed={changed}
        onDone={onLeave}
      />
    )
  if (editing)
    return (
      <TagEditor
        key={editing === 'new' ? 'new' : editing.id}
        existing={editing === 'new' ? null : editing}
        lifetime={lifetime}
        busy={busy}
        setBusy={setBusy}
        changed={changed}
        onDeleted={onDeleted}
        onOffer={onOffer}
        leaveLabel={leaveLabel}
        onLeave={onLeave}
      />
    )
  return (
    <TagListView
      search={search}
      onSearchChange={onSearchChange}
      onSelect={onSelect}
      onDone={onDone}
    />
  )
}

/** The dialog's title, and the line under it where it has one. */
function ManagerHeading({
  offer,
  editing,
}: {
  offer: RuleOffer | null
  editing: Editing
}) {
  if (offer)
    return (
      <DialogHeader>
        <DialogTitle>Apply rule to existing files?</DialogTitle>
        <DialogDescription className="break-words">
          {ruleOfferLine(offer.tag)}
        </DialogDescription>
      </DialogHeader>
    )
  if (editing)
    return (
      <DialogHeader>
        <DialogTitle>{editing === 'new' ? 'New tag' : 'Edit tag'}</DialogTitle>
      </DialogHeader>
    )
  return (
    <DialogHeader>
      <DialogTitle>Tags</DialogTitle>
      <DialogDescription>
        Group files across folders. Each file can have several tags.
      </DialogDescription>
    </DialogHeader>
  )
}

/** The tags, to pick one to edit, and the way to a new one. */
function TagListView({
  search,
  onSearchChange,
  onSelect,
  onDone,
}: {
  search: string
  onSearchChange: (search: string) => void
  onSelect: (tag: TagView | 'new') => void
  onDone: () => void
}) {
  const { tags, loading, error, reload } = useTags()
  return (
    <>
      <TagList
        tags={tags}
        loading={loading}
        loadError={error}
        onRetry={() => void reload()}
        search={search}
        onSearchChange={onSearchChange}
        onSelect={onSelect}
      />
      <DialogFooter>
        <Button variant="ghost" onClick={onDone}>
          Done
        </Button>
        <Button onClick={() => onSelect('new')}>
          <Plus className="mr-2 h-4 w-4" />
          Create tag
        </Button>
      </DialogFooter>
    </>
  )
}

/**
 * Right after a rule is saved: whether the files already uploaded get it
 * too. Either answer finishes with the tag.
 */
function RuleOfferActions({
  offer,
  lifetime,
  busy,
  setBusy,
  changed,
  onDone,
}: {
  offer: RuleOffer
  lifetime: RequestLifetime
  busy: boolean
  setBusy: (busy: boolean) => void
  changed: () => unknown
  onDone: () => void
}) {
  const { toast } = useToast()
  const [error, setError] = useState('')
  const apply = () =>
    runTagRequest(
      lifetime,
      setBusy,
      setError,
      'Couldn’t apply this rule. Try again.',
      async (signal) => {
        const result = await applyRule(offer.tag, signal)
        if (signal.aborted) return
        void changed()
        toast(ruleAppliedToast(result.count, offer.created))
        onDone()
      }
    )
  return (
    <>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <DialogFooter>
        <Button variant="ghost" disabled={busy} onClick={onDone}>
          Not now
        </Button>
        {/* The form's button went with the form; this one takes the keys. */}
        <Button autoFocus disabled={busy} onClick={() => void apply()}>
          {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
          Apply to existing files
        </Button>
      </DialogFooter>
    </>
  )
}

/** Mounted fresh for each tag, so the fields start from that tag. */
function TagEditor({
  existing,
  lifetime,
  busy,
  setBusy,
  changed,
  onDeleted,
  onOffer,
  leaveLabel,
  onLeave,
}: {
  existing: TagView | null
  lifetime: RequestLifetime
  busy: boolean
  setBusy: (busy: boolean) => void
  changed: () => unknown
  onDeleted: (id: string) => void
  /** The tag was saved with a rule it didn't have, which can be applied. */
  onOffer: (offer: RuleOffer) => void
  /** What the button that leaves without saving says. */
  leaveLabel: string
  /** Saved, deleted or given up: the form is finished with. */
  onLeave: () => void
}) {
  const { toast } = useToast()
  const { user } = usePermissions()
  const canApply = allows(user, 'applyTagRule')
  // Asked for as the form opens, so the confirm is whole when it shows.
  const usedBy = useUsedBy(existing && { tagId: existing.id })
  const [initial] = useState(() => draftFor(existing))
  const [name, setName] = useState(initial.name)
  const [automatic, setAutomatic] = useState(initial.automatic)
  const [source, setSource] = useState<RuleSource>(initial.source)
  const [phrase, setPhrase] = useState(initial.phrase)
  const [error, setError] = useState('')
  // Only return focus to Delete after cancelling, never on first open.
  const [confirmDelete, setConfirmDelete] = useState<boolean | null>(null)
  const [confirmApply, setConfirmApply] = useState(false)
  const run = (
    fallback: string,
    work: (signal: AbortSignal) => Promise<void>
  ) => runTagRequest(lifetime, setBusy, setError, fallback, work)
  const save = () =>
    run('Couldn’t save this tag. Try again.', async (signal) => {
      const draft = { name, automatic, source, phrase }
      const saved = await saveTag(existing, draft, signal)
      if (signal.aborted) return
      void changed()
      // Offered once, as the rule is saved. It stays in the tag's form
      // afterwards.
      if (canApply && savesNewRule(existing, draft))
        onOffer({ tag: saved, created: !existing })
      else onLeave()
      toast({ title: existing ? 'Tag saved' : 'Tag created' })
    })
  const remove = (tag: TagView, query: string) =>
    run('Couldn’t delete this tag. Try again.', async (signal) => {
      await apiRequest(`/api/tags/${tag.id}${query}`, {
        method: 'DELETE',
        signal,
        fallback: TAG_REQUEST_FAILED,
      })
      if (signal.aborted) return
      void changed()
      onDeleted(tag.id)
      onLeave()
      toast({ title: query ? 'Tag and files deleted' : 'Tag deleted' })
    })
  const apply = (tag: TagView) =>
    run('Couldn’t apply this rule. Try again.', async (signal) => {
      const result = await applyRule(tag, signal)
      if (signal.aborted) return
      void changed()
      setConfirmApply(false)
      toast(ruleAppliedToast(result.count))
    })
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        if (!busy && !confirmDelete) void save()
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
              Tag matching uploads.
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
      {existing && !confirmDelete && (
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
      {confirmDelete && existing ? (
        <DeleteTagConfirm
          tag={existing}
          usedBy={usedBy}
          busy={busy}
          onDelete={(query) => void remove(existing, query)}
          onCancel={() => {
            setError('')
            setConfirmDelete(false)
          }}
        />
      ) : (
        <DialogFooter className="border-t pt-4">
          {existing && (
            <Button
              type="button"
              variant="ghost"
              className="text-muted-foreground sm:mr-auto"
              autoFocus={confirmDelete === false}
              disabled={busy}
              onClick={() => {
                setError('')
                setConfirmApply(false)
                setConfirmDelete(true)
              }}
            >
              Delete tag…
            </Button>
          )}
          <Button
            type="button"
            variant="ghost"
            onClick={onLeave}
            disabled={busy}
          >
            {leaveLabel}
          </Button>
          <Button
            type="submit"
            disabled={busy || !name.trim() || (automatic && !phrase.trim())}
          >
            {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {existing ? 'Save tag' : 'Create tag'}
          </Button>
        </DialogFooter>
      )}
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
        Save the rule before applying it to existing files.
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
          ? 'Matches text read from images automatically or with Extract text.'
          : 'Matches any part of the filename.'}{' '}
        Ignores case.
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
            Apply this rule to existing files? Other tags stay in place. Removed
            tags stay removed.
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
  tag,
  usedBy,
  busy,
  onDelete,
  onCancel,
}: {
  tag: TagView
  /** What saves the tag in its upload settings, once that is known. */
  usedBy: string | null
  busy: boolean
  onDelete: (query: string) => void
  onCancel: () => void
}) {
  const { option, deleting, query } = useDeleteFilesOption(
    'tag',
    tag.fileCount,
    busy
  )
  return (
    <div className="rounded-lg border border-destructive/30 p-3 text-sm">
      <p>{deleteTagQuestion(tag, deleting)}</p>
      {usedBy && <p className="mt-1">{usedBy}</p>}
      {option && <div className="mt-3">{option}</div>}
      <div className="mt-3 flex flex-wrap gap-2">
        <Button
          type="button"
          size="sm"
          variant="destructive"
          disabled={busy}
          onClick={() => onDelete(query)}
        >
          {deleting ? 'Delete tag and files' : 'Delete tag'}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={busy}
          autoFocus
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
        <p className="text-sm font-medium">No tags yet</p>
        <p className="mx-auto mt-2 max-w-xs text-sm leading-6 text-muted-foreground">
          Tag files by hand or set a rule for new uploads.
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
              <span className="block truncate text-sm font-semibold">
                {tag.name}
              </span>
              <span className="mt-0.5 flex items-center gap-1.5 text-xs tabular-nums text-muted-foreground">
                {tag.fileCount.toLocaleString('en-US')}{' '}
                {tag.fileCount === 1 ? 'file' : 'files'}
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
