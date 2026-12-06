'use client'

import {
  type Dispatch,
  type RefObject,
  type SetStateAction,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react'

import { useRouter } from 'next/navigation'

import {
  AlertCircle,
  ChevronDown,
  ChevronRight,
  Loader2,
  Lock,
  Plus,
  Save,
  Search,
  Shield,
  ShieldCheck,
  Trash2,
  Users,
} from 'lucide-react'
import { useSession } from 'next-auth/react'

import { PageHeader, pagePanelClassName } from '@/components/layout/page-header'
import {
  colorSwatchClassName,
  destructiveActionClassName,
  numberFieldClassName,
} from '@/components/shared/form-styles'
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
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'

import { apiRequest } from '@/lib/client/request'
import { PERMISSION_GROUPS, hasPermission } from '@/lib/permissions/catalog'
import {
  ROLE_LIMITS,
  canGrantPermissions,
  canManageRole,
  isEveryoneRole,
  roleCanHold,
} from '@/lib/permissions/policy'
import { cn } from '@/lib/utils'

import { type ListedRole as Role, readRoles } from '@/hooks/use-roles'
import { useToast } from '@/hooks/use-toast'

import {
  type Draft,
  blank,
  canEditRole,
  maxRolePosition,
  rolePositionProblem,
} from './role-editor'
import { type EveryoneLimits, RoleLimits } from './role-limits'

/** The editable copy of a role, or a blank one for a new role. */
function draftFor(role: Role | 'new'): Draft {
  if (role === 'new') return { ...blank }
  return {
    name: role.name,
    description: role.description,
    color: role.color,
    position: role.position,
    permissions: [...role.permissions],
    maxUploadMb: role.maxUploadMb,
    storageQuotaMb: role.storageQuotaMb,
    unlimitedStorage: role.unlimitedStorage,
  }
}

/** Saves the draft and answers with the saved role's id when it has one. */
async function saveRole(
  selectedId: string | null,
  isEveryone: boolean,
  draft: Draft
) {
  // Everyone keeps its name and position, and its limits are settings.
  const body = isEveryone
    ? {
        description: draft.description,
        color: draft.color,
        permissions: draft.permissions,
      }
    : draft
  const result = await apiRequest<{ id?: string; role?: { id: string } }>(
    selectedId ? `/api/roles/${selectedId}` : '/api/roles',
    {
      method: selectedId ? 'PATCH' : 'POST',
      body,
      fallback: 'Could not save this role.',
    }
  )
  return selectedId || result.role?.id || result.id
}

function permissionGroups(granted: ReadonlySet<string>, search: string) {
  return PERMISSION_GROUPS.map((group) => ({
    ...group,
    total: group.permissions.length,
    explicit: group.permissions.filter((permission) =>
      granted.has(permission.key)
    ).length,
    permissions: group.permissions.filter((permission) =>
      `${group.label} ${permission.label} ${permission.description}`
        .toLowerCase()
        .includes(search)
    ),
  })).filter((group) => group.permissions.length)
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

export function RoleManager({ everyone }: { everyone: EveryoneLimits }) {
  const { data: session, update } = useSession()
  const actor = session?.user
  const router = useRouter()
  const { toast } = useToast()
  const [roles, setRoles] = useState<Role[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [savedDraft, setSavedDraft] = useState('')
  const [query, setQuery] = useState('')
  const [expandedGroups, setExpandedGroups] = useState<string[]>([])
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
    setQuery('')
    setExpandedGroups([])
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
    const removed = new Set(keys)
    setDraft(
      (current) =>
        current && {
          ...current,
          permissions: enabled
            ? [...new Set([...current.permissions, ...keys])]
            : current.permissions.filter((key) => !removed.has(key)),
        }
    )
  }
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
          'Permissions apply immediately, including existing sessions and integrations.',
      })
    } catch (error) {
      setError(
        error instanceof Error ? error.message : 'Could not save this role.'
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
        fallback: 'Could not delete this role.',
      })
      const loaded = await load()
      if (loaded[0]) select(loaded[0])
      await update()
      router.refresh()
      toast({
        title: 'Role deleted',
        description:
          'Members retain permissions from their remaining roles and Everyone.',
      })
    } catch (error) {
      setError(
        error instanceof Error ? error.message : 'Could not delete this role.'
      )
    }
    setBusy(false)
    setDeleting(false)
  }

  const search = query.trim().toLowerCase()
  const granted = new Set(draft?.permissions)
  const administrator = granted.has('administrator')
  const groups = permissionGroups(granted, search)

  return (
    <div className="mx-auto max-w-7xl space-y-7">
      <PageHeader
        title="Roles"
        actions={
          <Button
            onClick={() => requestSelection('new')}
            disabled={busy || !canManageRole(actor, blank)}
          >
            <Plus className="h-4 w-4" />
            Create role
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
                <RoleLimits
                  key={selectedId ?? 'new'}
                  limits={draft}
                  onChange={(limits) => setDraft({ ...draft, ...limits })}
                  isEveryone={isEveryone}
                  everyone={everyone}
                  storageExempt={
                    granted.has('administrator')
                      ? 'Administrator'
                      : granted.has('quotas.bypass')
                        ? 'Bypass storage quota'
                        : null
                  }
                  editable={
                    editable && !busy && hasPermission(actor, 'administrator')
                  }
                  canOpenSettings={hasPermission(actor, 'settings.read')}
                />
                <PermissionsEditor
                  granted={granted}
                  grantedCount={draft.permissions.length}
                  administrator={administrator}
                  query={query}
                  onQueryChange={setQuery}
                  search={search}
                  groups={groups}
                  expandedGroups={expandedGroups}
                  onExpandedGroupsChange={setExpandedGroups}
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

type PermissionGroupView = ReturnType<typeof permissionGroups>[number]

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
      {/* The same unboxed aside note as Settings and Profile. */}
      <div className="border-t border-border/60 px-3.5 pt-6 text-xs leading-relaxed text-muted-foreground">
        <ShieldCheck className="mb-3 h-5 w-5" aria-hidden="true" />
        <p>
          Roles only add permissions. Switching one off doesn&apos;t remove it
          if Everyone or another role grants it.
        </p>
        <p className="mt-3">
          Higher positions manage lower ones. Only administrators can grant more
          than they have.
        </p>
      </div>
    </aside>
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
        <h2 ref={headingRef} tabIndex={-1} className="text-base font-semibold">
          {selected ? selected.name : 'New role'}
        </h2>
        {selected && (
          <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
            <Users className="h-4 w-4" aria-hidden="true" />
            {isEveryone
              ? 'Applies to every account'
              : `${selected.memberCount} ${selected.memberCount === 1 ? 'member' : 'members'}`}
          </span>
        )}
      </div>
      {!editable && (
        <Alert variant="info" role="status" className="mb-5">
          <Lock aria-hidden="true" />
          <AlertDescription>
            This role is at or above your highest role. You can review its
            permissions; an administrator can change them.
          </AlertDescription>
        </Alert>
      )}
      <fieldset
        disabled={!editable || busy}
        className="grid grid-cols-[minmax(0,1fr)_3.5rem] gap-x-3 gap-y-5 sm:grid-cols-[minmax(0,1fr)_110px] sm:gap-5"
      >
        <div className="space-y-2">
          <Label htmlFor="role-name">Role name</Label>
          <Input
            id="role-name"
            ref={nameRef}
            required
            maxLength={ROLE_LIMITS.name}
            disabled={isEveryone}
            placeholder="For example, Moderator"
            value={draft.name}
            onChange={(event) =>
              onChange({ ...draft, name: event.target.value })
            }
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="role-color">Color</Label>
          <Input
            id="role-color"
            type="color"
            className={cn('cursor-pointer p-1.5', colorSwatchClassName)}
            value={draft.color}
            onChange={(event) =>
              onChange({ ...draft, color: event.target.value })
            }
          />
        </div>
        <div className="col-span-2 space-y-2">
          <Label htmlFor="role-description">
            Description{' '}
            <span className="font-normal text-muted-foreground">
              (optional)
            </span>
          </Label>
          <Input
            id="role-description"
            maxLength={ROLE_LIMITS.description}
            placeholder="What is this role for?"
            value={draft.description}
            onChange={(event) =>
              onChange({
                ...draft,
                description: event.target.value,
              })
            }
          />
        </div>
        {!isEveryone && (
          <div className="col-span-2 space-y-2">
            <Label htmlFor="role-position">Position</Label>
            <Input
              id="role-position"
              className={numberFieldClassName}
              type="number"
              inputMode="numeric"
              min={ROLE_LIMITS.position.min}
              max={maxPosition}
              required
              value={draft.position}
              onChange={(event) =>
                onChange({
                  ...draft,
                  position: Number(event.target.value),
                })
              }
              aria-invalid={Boolean(positionProblem)}
              aria-describedby="role-position-hint"
            />
            <p
              id="role-position-hint"
              className={cn(
                'text-xs',
                positionProblem ? 'text-destructive' : 'text-muted-foreground'
              )}
            >
              {positionProblem ??
                'Higher numbers rank higher. Roles at the same position can’t manage one another.'}
            </p>
          </div>
        )}
      </fieldset>
    </section>
  )
}

function PermissionsHeader({
  administrator,
  grantedCount,
  query,
  onQueryChange,
  noMatches,
}: {
  administrator: boolean
  grantedCount: number
  query: string
  onQueryChange: (query: string) => void
  noMatches: boolean
}) {
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold">Permissions</h2>
          <p className="mt-1 text-xs text-muted-foreground">
            {administrator
              ? 'All permissions, including permissions added in the future.'
              : `${grantedCount} granted by this role`}
          </p>
        </div>
        <div className="relative w-full sm:w-64">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
            aria-hidden="true"
          />
          <Input
            aria-label="Search permissions"
            className="pl-9"
            placeholder="Find a permission…"
            value={query}
            onChange={(event) => onQueryChange(event.target.value)}
          />
        </div>
      </div>
      {/* The shared note surface rather than a primary tint,
          which reads as a grey, disabled block in light themes. */}
      {administrator && (
        <Alert variant="info" role="status">
          <Shield aria-hidden="true" />
          <AlertDescription>
            <strong className="font-medium">
              Administrator grants complete access.
            </strong>{' '}
            Individual switches below do not restrict this role. Keep this
            permission for people you trust to manage the whole instance.
          </AlertDescription>
        </Alert>
      )}
      {noMatches && (
        <p className="py-8 text-center text-sm text-muted-foreground">
          No permissions match your search.
        </p>
      )}
    </>
  )
}

function PermissionGroup({
  group,
  search,
  expanded,
  onExpandedChange,
  administrator,
  granted,
  editable,
  busy,
  canToggle,
  onToggle,
}: {
  group: PermissionGroupView
  search: string
  expanded: boolean
  onExpandedChange: (open: boolean) => void
  administrator: boolean
  granted: ReadonlySet<string>
  editable: boolean
  busy: boolean
  canToggle: (permission: string) => boolean
  onToggle: (keys: string[], enabled: boolean) => void
}) {
  const grantable = group.permissions
    .map((permission) => permission.key)
    .filter(canToggle)
  const allEnabled =
    grantable.length > 0 && grantable.every((key) => granted.has(key))
  return (
    <Collapsible
      key={group.id}
      open={Boolean(search) || expanded}
      onOpenChange={(open) => {
        if (search) return
        onExpandedChange(open)
      }}
      className="overflow-hidden rounded-2xl border border-border/60 bg-panel shadow-sm"
    >
      <h3>
        <CollapsibleTrigger asChild>
          <button
            data-flare-control
            type="button"
            className="group flex w-full items-start justify-between gap-3 px-5 py-4 text-left transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:px-6"
          >
            <span className="min-w-0">
              <span className="block text-sm font-semibold">{group.label}</span>
              <span className="mt-1 block text-xs font-normal leading-relaxed text-muted-foreground">
                {group.description}
              </span>
              <span className="mt-2 block text-xs font-normal tabular-nums text-muted-foreground">
                {administrator
                  ? `All ${group.total} via Administrator`
                  : `${group.explicit} / ${group.total} explicitly granted`}
              </span>
            </span>
            <ChevronDown
              aria-hidden="true"
              className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground transition-transform group-data-[state=open]:rotate-180 motion-reduce:transition-none"
            />
          </button>
        </CollapsibleTrigger>
      </h3>
      <CollapsibleContent>
        {editable && grantable.length > 1 && !administrator && (
          <div className="flex justify-end border-t px-3 py-1.5 sm:px-6">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => onToggle(grantable, !allEnabled)}
            >
              {search
                ? allEnabled
                  ? 'Clear matches'
                  : 'Enable matches'
                : allEnabled
                  ? 'Clear group'
                  : 'Enable group'}
            </Button>
          </div>
        )}
        <div className="divide-y border-t">
          {group.permissions.map((permission) => {
            const administratorOverride =
              administrator && permission.key !== 'administrator'
            const disabled =
              !editable ||
              busy ||
              administratorOverride ||
              !canToggle(permission.key)
            return (
              <div
                key={permission.key}
                className="flex items-center justify-between gap-5 px-6 py-4"
              >
                <div>
                  <Label
                    htmlFor={`permission-${permission.key}`}
                    className="text-sm"
                  >
                    {permission.label}
                  </Label>
                  <p
                    id={`description-${permission.key}`}
                    className="mt-1 text-xs leading-relaxed text-muted-foreground"
                  >
                    {permission.description}
                  </p>
                </div>
                <Switch
                  id={`permission-${permission.key}`}
                  aria-describedby={`description-${permission.key}`}
                  checked={administratorOverride || granted.has(permission.key)}
                  disabled={disabled}
                  onCheckedChange={(enabled) =>
                    onToggle([permission.key], enabled)
                  }
                />
              </div>
            )
          })}
        </div>
      </CollapsibleContent>
    </Collapsible>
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
        Save role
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
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete {selected?.name}?</AlertDialogTitle>
          <AlertDialogDescription>
            This removes the role from {selected?.memberCount ?? 0}{' '}
            {selected?.memberCount === 1 ? 'member' : 'members'}. They keep
            permissions from Everyone and their other roles. This cannot be
            undone.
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
            Your changes to this role have not been saved.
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

function PermissionsEditor({
  granted,
  grantedCount,
  administrator,
  query,
  onQueryChange,
  search,
  groups,
  expandedGroups,
  onExpandedGroupsChange,
  editable,
  busy,
  canToggle,
  onToggle,
}: {
  granted: ReadonlySet<string>
  grantedCount: number
  administrator: boolean
  query: string
  onQueryChange: (query: string) => void
  search: string
  groups: PermissionGroupView[]
  expandedGroups: string[]
  onExpandedGroupsChange: Dispatch<SetStateAction<string[]>>
  editable: boolean
  busy: boolean
  canToggle: (permission: string) => boolean
  onToggle: (keys: string[], enabled: boolean) => void
}) {
  const expanded = new Set(expandedGroups)
  return (
    <section className="space-y-4">
      <PermissionsHeader
        administrator={administrator}
        grantedCount={grantedCount}
        query={query}
        onQueryChange={onQueryChange}
        noMatches={groups.length === 0}
      />
      {groups.map((group) => (
        <PermissionGroup
          key={group.id}
          group={group}
          search={search}
          expanded={expanded.has(group.id)}
          onExpandedChange={(open) =>
            onExpandedGroupsChange((previous) =>
              open
                ? [...previous, group.id]
                : previous.filter((id) => id !== group.id)
            )
          }
          administrator={administrator}
          granted={granted}
          editable={editable}
          busy={busy}
          canToggle={canToggle}
          onToggle={onToggle}
        />
      ))}
    </section>
  )
}
