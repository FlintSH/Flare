'use client'

import { type RefObject, useCallback, useEffect, useRef, useState } from 'react'

import {
  AlertCircle,
  ChevronRight,
  Loader2,
  Lock,
  Plus,
  Save,
  ShieldCheck,
  Trash2,
  Users,
} from 'lucide-react'

import { PageHeader, pagePanelClassName } from '@/components/layout/page-header'
import { destructiveActionClassName } from '@/components/shared/form-styles'
import { SaveBar } from '@/components/shared/save-bar'
import { Alert, AlertDescription } from '@/components/ui/alert'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { cardTitleClassName } from '@/components/ui/card'

import { useSession } from '@/lib/auth/client'
import { apiRequest } from '@/lib/client/request'
import {
  canGrantPermissions,
  isEveryoneRole,
  roleCanHold,
} from '@/lib/permissions/policy'
import { useRouter } from '@/lib/router/navigation'
import { cn } from '@/lib/utils'

import { useNewIntent } from '@/hooks/use-new-intent'
import { type ListedRole as Role, readRoles } from '@/hooks/use-roles'
import { useToast } from '@/hooks/use-toast'

import {
  type Draft,
  blank,
  canCreateRole,
  canEditRole,
  maxRolePosition,
  rolePositionProblem,
  saveRole,
  withPermissions,
} from './role-editor'
import { PermissionsEditor, RoleFields } from './role-form'
import { RoleMembers } from './role-members'

/** The editable copy of a role, or a blank one for a new role. */
function draftFor(role: Role | 'new'): Draft {
  if (role === 'new') return { ...blank }
  return {
    name: role.name,
    description: role.description,
    color: role.color,
    position: role.position,
    permissions: [...role.permissions],
  }
}

function revealEditor(
  target: 'role' | 'new',
  editor: HTMLFormElement | null,
  name: HTMLInputElement | null,
  heading: HTMLHeadingElement | null
) {
  // Below lg the editor sits under the role list, often off screen.
  const stacked = window.matchMedia('(max-width: 1023px)').matches
  if (stacked)
    editor?.scrollIntoView({
      block: 'start',
      behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches
        ? 'auto'
        : 'smooth',
    })
  // Focus follows the scroll, so the next Tab continues in the editor.
  if (target === 'new') name?.focus({ preventScroll: stacked })
  else if (stacked) heading?.focus({ preventScroll: true })
}

export function RoleManager() {
  const { data: session, update } = useSession()
  const actor = session?.user
  const router = useRouter()
  const { toast } = useToast()
  const [roles, setRoles] = useState<Role[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [savedDraft, setSavedDraft] = useState('')
  // A new number clears the permission search and closes its groups.
  const [editorKey, setEditorKey] = useState(0)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [pendingSelection, setPendingSelection] = useState<Role | 'new' | null>(
    null
  )
  const editorRef = useRef<HTMLFormElement>(null)
  const nameRef = useRef<HTMLInputElement>(null)
  const headingRef = useRef<HTMLHeadingElement>(null)
  // Set when someone picks a role or starts a new one, so the editor can be
  // brought into view once it has rendered.
  const reveal = useRef<'role' | 'new' | null>(null)
  // Set when "Discard changes" starts a new role: the dialog would otherwise
  // hand focus back to the button that opened it as it closes.
  const focusNameOnClose = useRef(false)
  const selected = roles.find((role) => role.id === selectedId)
  const isEveryone = isEveryoneRole(selected)
  const editable = canEditRole(actor, selected)
  const canToggle = (permission: string) =>
    roleCanHold(selected, permission) &&
    canGrantPermissions(actor, [permission])
  const dirty = draft !== null && JSON.stringify(draft) !== savedDraft
  const positionProblem =
    draft && editable && !isEveryone
      ? rolePositionProblem(actor, draft.position)
      : null

  const select = useCallback((role: Role | 'new') => {
    const next = draftFor(role)
    setSelectedId(role === 'new' ? null : role.id)
    setDraft(next)
    setSavedDraft(JSON.stringify(next))
    setError('')
    setEditorKey((key) => key + 1)
  }, [])
  async function load() {
    const { roles } = await readRoles()
    setRoles(roles)
    return roles
  }
  useEffect(() => {
    let cancelled = false
    readRoles()
      .then(({ roles: loaded }) => {
        if (cancelled) return
        setRoles(loaded)
        if (loaded[0]) select(loaded[0])
      })
      .catch((error) => {
        if (!cancelled) setError(error.message)
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [select])

  function open(role: Role | 'new') {
    select(role)
    reveal.current = role === 'new' ? 'new' : 'role'
  }
  function requestSelection(role: Role | 'new') {
    if (dirty) setPendingSelection(role)
    else open(role)
  }
  useEffect(() => {
    const target = reveal.current
    if (!target || !draft) return
    reveal.current = null
    revealEditor(target, editorRef.current, nameRef.current, headingRef.current)
  }, [draft])
  function toggle(keys: string[], enabled: boolean) {
    setDraft((current) => current && withPermissions(current, keys, enabled))
  }
  // Search and links elsewhere start a role with `?new=role`.
  useNewIntent(
    'role',
    () => requestSelection('new'),
    !loading && canCreateRole(actor)
  )
  async function save() {
    if (!draft) return
    setBusy(true)
    setError('')
    try {
      const savedId = await saveRole(selectedId, isEveryone, draft)
      const loaded = await load()
      const saved =
        loaded.find((role) => role.id === savedId) ||
        loaded.find((role) => role.name === draft.name)
      if (saved) select(saved)
      await update()
      router.refresh()
      toast({
        title: 'Role saved',
        description:
          'Existing sessions and integrations use the new permissions immediately.',
      })
    } catch (error) {
      setError(
        error instanceof Error ? error.message : 'Couldn’t save this role.'
      )
    }
    setBusy(false)
  }
  async function remove() {
    if (!selected) return
    setBusy(true)
    setError('')
    try {
      await apiRequest(`/api/roles/${selected.id}`, {
        method: 'DELETE',
        fallback: 'Couldn’t delete this role.',
      })
      const loaded = await load()
      if (loaded[0]) select(loaded[0])
      await update()
      router.refresh()
      toast({
        title: 'Role deleted',
        description:
          selected.memberCount > 0
            ? 'Members retain permissions from their remaining roles and Everyone.'
            : undefined,
      })
    } catch (error) {
      setError(
        error instanceof Error ? error.message : 'Couldn’t delete this role.'
      )
    }
    setBusy(false)
    setDeleting(false)
  }

  return (
    <div className="mx-auto max-w-7xl space-y-7">
      <PageHeader
        title="Roles"
        actions={
          <Button
            onClick={() => requestSelection('new')}
            disabled={busy || !canCreateRole(actor)}
          >
            <Plus className="h-4 w-4" />
            New role
          </Button>
        }
      />
      {loading ? (
        <div
          role="status"
          className="flex items-center gap-2 py-12 text-muted-foreground"
        >
          <Loader2 className="h-5 w-5 animate-spin" />
          Loading roles…
        </div>
      ) : (
        <div className="grid min-w-0 gap-6 lg:grid-cols-[250px_minmax(0,1fr)] lg:gap-9">
          <RoleList
            roles={roles}
            draft={draft}
            selectedId={selectedId}
            busy={busy}
            onSelect={requestSelection}
          />
          <div className="min-w-0 space-y-5">
            {error && (
              <Alert variant="destructive">
                <AlertCircle aria-hidden="true" />
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}
            {draft && (
              // react-doctor-disable-next-line react-doctor/no-prevent-default -- a client editor that saves through the API and keeps its draft when a save fails
              <form
                id="role-editor"
                ref={editorRef}
                onSubmit={(event) => {
                  event.preventDefault()
                  void save()
                }}
                className="scroll-mt-24 space-y-5"
              >
                <RoleDetails
                  draft={draft}
                  onChange={setDraft}
                  selected={selected}
                  isEveryone={isEveryone}
                  editable={editable}
                  busy={busy}
                  maxPosition={maxRolePosition(actor)}
                  positionProblem={positionProblem}
                  nameRef={nameRef}
                  headingRef={headingRef}
                />
                {/* Everyone's members are every account. */}
                {!isEveryone && (
                  <RoleMembers
                    role={selected}
                    // The member counts beside each role.
                    onChanged={() =>
                      void load().catch((error: unknown) =>
                        setError(
                          error instanceof Error
                            ? error.message
                            : 'Couldn’t load roles.'
                        )
                      )
                    }
                  />
                )}
                <PermissionsEditor
                  key={editorKey}
                  permissions={draft.permissions}
                  editable={editable}
                  busy={busy}
                  canToggle={canToggle}
                  onToggle={toggle}
                />
                {/* Saving lives at the end of the editor column, in the
                    save bar every editor shares. It follows the screen only
                    while there is something to save, so it never hides the
                    form when nothing has changed. */}
                <RoleSaveBar
                  selected={selected}
                  dirty={dirty}
                  isEveryone={isEveryone}
                  editable={editable}
                  busy={busy}
                  positionProblem={positionProblem}
                  onDelete={() => setDeleting(true)}
                />
              </form>
            )}
            <RoleGuidance className="lg:hidden" />
          </div>
        </div>
      )}
      <DeleteRoleDialog
        open={deleting}
        onOpenChange={setDeleting}
        selected={selected}
        busy={busy}
        onConfirm={() => void remove()}
      />
      <DiscardChangesDialog
        open={pendingSelection !== null}
        onCancel={() => setPendingSelection(null)}
        onCloseAutoFocus={(event) => {
          if (!focusNameOnClose.current) return
          focusNameOnClose.current = false
          event.preventDefault()
          nameRef.current?.focus()
        }}
        onDiscard={() => {
          focusNameOnClose.current = pendingSelection === 'new'
          if (pendingSelection) open(pendingSelection)
          setPendingSelection(null)
        }}
      />
    </div>
  )
}

function RoleList({
  roles,
  draft,
  selectedId,
  busy,
  onSelect,
}: {
  roles: Role[]
  draft: Draft | null
  selectedId: string | null
  busy: boolean
  onSelect: (role: Role) => void
}) {
  return (
    <aside className="min-w-0 space-y-5">
      <nav aria-label="Roles" className="space-y-1">
        {draft && !selectedId && (
          <div className="flex w-full items-center gap-3 rounded-xl border border-dashed border-border bg-card px-3 py-3">
            <span
              className="h-3 w-3 shrink-0 rounded-full"
              style={{ backgroundColor: draft.color }}
              aria-hidden="true"
            />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium">
                {draft.name.trim() || 'New role'}
              </span>
              <span className="mt-1 block text-xs text-muted-foreground">
                Not saved yet
              </span>
            </span>
          </div>
        )}
        {roles.map((role) => (
          <button
            key={role.id}
            type="button"
            onClick={() => onSelect(role)}
            disabled={busy}
            aria-current={selectedId === role.id ? 'page' : undefined}
            className={cn(
              'flex w-full items-center gap-3 rounded-xl border px-3 py-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background',
              selectedId === role.id
                ? 'border-border bg-card shadow-sm'
                : 'border-transparent hover:bg-muted/40'
            )}
          >
            <span
              className="h-3 w-3 shrink-0 rounded-full"
              style={{ backgroundColor: role.color }}
              aria-hidden="true"
            />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium">
                {role.name}
              </span>
              <span className="mt-1 block text-xs text-muted-foreground">
                {isEveryoneRole(role)
                  ? 'Every account'
                  : `${role.memberCount} ${role.memberCount === 1 ? 'member' : 'members'}`}
              </span>
            </span>
            <ChevronRight
              className="h-4 w-4 text-muted-foreground"
              aria-hidden="true"
            />
          </button>
        ))}
      </nav>
      <RoleGuidance className="hidden lg:block" />
    </aside>
  )
}

function RoleGuidance({ className }: { className: string }) {
  return (
    <div
      className={cn(
        className,
        'border-t border-border/60 px-3.5 pt-6 text-xs leading-relaxed text-muted-foreground'
      )}
    >
      <ShieldCheck className="mb-3 h-5 w-5" aria-hidden="true" />
      <p>
        Permissions add up. A permission stays active if Everyone or another
        role grants it.
      </p>
      <p className="mt-3">
        Higher roles manage lower ones. You can only grant permissions you have.
      </p>
    </div>
  )
}

function RoleDetails({
  draft,
  onChange,
  selected,
  isEveryone,
  editable,
  busy,
  maxPosition,
  positionProblem,
  nameRef,
  headingRef,
}: {
  draft: Draft
  onChange: (draft: Draft) => void
  selected: Role | undefined
  isEveryone: boolean
  editable: boolean
  busy: boolean
  maxPosition: number
  positionProblem: string | null
  nameRef: RefObject<HTMLInputElement | null>
  headingRef: RefObject<HTMLHeadingElement | null>
}) {
  return (
    <section className={pagePanelClassName}>
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <h2 ref={headingRef} tabIndex={-1} className={cardTitleClassName}>
          {selected ? selected.name : 'New role'}
        </h2>
        {/* Other roles list their members below. */}
        {isEveryone && (
          <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
            <Users className="h-4 w-4" aria-hidden="true" />
            Applies to every account
          </span>
        )}
      </div>
      {!editable && (
        <Alert variant="info" role="status" className="mb-5">
          <Lock aria-hidden="true" />
          <AlertDescription>
            {selected?.permissions.includes('administrator')
              ? 'Only an administrator can edit this role.'
              : 'This role is at or above your rank. Ask an administrator to edit it.'}
          </AlertDescription>
        </Alert>
      )}
      <RoleFields
        draft={draft}
        onChange={onChange}
        isEveryone={isEveryone}
        disabled={!editable || busy}
        maxPosition={maxPosition}
        positionProblem={positionProblem}
        nameRef={nameRef}
      />
    </section>
  )
}

function RoleSaveBar({
  selected,
  dirty,
  isEveryone,
  editable,
  busy,
  positionProblem,
  onDelete,
}: {
  selected: Role | undefined
  dirty: boolean
  isEveryone: boolean
  editable: boolean
  busy: boolean
  positionProblem: string | null
  onDelete: () => void
}) {
  return (
    <SaveBar
      sticky={dirty}
      tone={!selected || dirty ? 'unsaved' : 'saved'}
      title={
        !selected
          ? 'New role, not saved yet'
          : dirty
            ? 'Unsaved changes'
            : 'All changes saved'
      }
    >
      {selected && !isEveryone && editable && (
        <Button
          type="button"
          variant="outline"
          className="text-destructive hover:bg-danger/10 hover:text-destructive"
          disabled={busy}
          onClick={onDelete}
        >
          <Trash2 aria-hidden="true" />
          Delete
        </Button>
      )}
      <Button
        type="submit"
        disabled={busy || !editable || !dirty || !!positionProblem}
      >
        {busy ? (
          <Loader2 className="animate-spin" aria-hidden="true" />
        ) : (
          <Save aria-hidden="true" />
        )}
        {selected ? 'Save role' : 'Create role'}
      </Button>
    </SaveBar>
  )
}

function DeleteRoleDialog({
  open,
  onOpenChange,
  selected,
  busy,
  onConfirm,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  selected: Role | undefined
  busy: boolean
  onConfirm: () => void
}) {
  const members = selected?.memberCount ?? 0
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete {selected?.name}?</AlertDialogTitle>
          <AlertDialogDescription>
            {members > 0 &&
              `This removes the role from ${members.toLocaleString('en-US')} ${members === 1 ? 'member' : 'members'}. They keep permissions from Everyone and their other roles. `}
            This cannot be undone.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            disabled={busy}
            className={destructiveActionClassName}
            onClick={(event) => {
              event.preventDefault()
              onConfirm()
            }}
          >
            Delete role
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

function DiscardChangesDialog({
  open,
  onCancel,
  onCloseAutoFocus,
  onDiscard,
}: {
  open: boolean
  onCancel: () => void
  onCloseAutoFocus: (event: Event) => void
  onDiscard: () => void
}) {
  return (
    <AlertDialog
      open={open}
      onOpenChange={(open) => {
        if (!open) onCancel()
      }}
    >
      <AlertDialogContent onCloseAutoFocus={onCloseAutoFocus}>
        <AlertDialogHeader>
          <AlertDialogTitle>Discard unsaved changes?</AlertDialogTitle>
          <AlertDialogDescription>
            You’ll lose your edits to this role.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep editing</AlertDialogCancel>
          <AlertDialogAction onClick={onDiscard}>
            Discard changes
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
