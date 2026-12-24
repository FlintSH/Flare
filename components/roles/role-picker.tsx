import { useEffect, useRef, useState } from 'react'

import { Plus } from 'lucide-react'

import {
  formDialogBodyClassName,
  formDialogClassName,
  formDialogFooterClassName,
} from '@/components/shared/form-styles'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'

import { errorMessage } from '@/lib/client/request'
import { canGrantPermissions } from '@/lib/permissions/policy'
import { cn } from '@/lib/utils'
import { scrollFadeRef } from '@/lib/utils/scroll-fade'

import { useAccountRefresh } from '@/hooks/use-account-query'
import { usePermissions } from '@/hooks/use-permissions'

import { type RoleChip, RoleDot } from './role-badges'
import {
  blank,
  canCreateRole,
  maxRolePosition,
  rolePositionProblem,
  saveRole,
  withPermissions,
} from './role-editor'
import { PermissionsEditor, RoleFields } from './role-form'

/**
 * The roles to give an account or an invite. People who may create roles get
 * "New role" at the end of the list: it opens the role editor over whatever
 * holds the picker, and the role it saves is ticked when it closes.
 */
export function RolePicker<Role extends RoleChip>({
  roles,
  selected,
  onChange,
  isDisabled,
}: {
  roles: Role[]
  selected: readonly string[]
  onChange: (roleIds: string[]) => void
  isDisabled?: (role: Role) => boolean
}) {
  const { user } = usePermissions()
  const [creating, setCreating] = useState(false)
  const [created, setCreated] = useState('')
  const list = useRef<HTMLDivElement>(null)
  const opener = useRef<HTMLButtonElement>(null)
  const mayCreate = canCreateRole(user)
  // A long list scrolls, and the new role may sort out of view.
  useEffect(() => {
    if (!created) return
    for (const box of list.current?.querySelectorAll('input') ?? [])
      if (box.value === created) box.scrollIntoView({ block: 'nearest' })
  }, [created])
  if (!roles.length && !mayCreate) return null
  return (
    <div ref={list}>
      <div className="divide-y overflow-hidden rounded-xl border">
        {roles.length > 0 && (
          <div className="max-h-48 divide-y overflow-y-auto">
            {roles.map((role) => (
              <label
                key={role.id}
                className="flex cursor-pointer items-center gap-3 px-3 py-2.5 text-sm transition-colors hover:bg-muted/40 has-[:disabled]:cursor-not-allowed has-[:disabled]:text-muted-foreground has-[:disabled]:hover:bg-transparent"
              >
                <input
                  type="checkbox"
                  value={role.id}
                  checked={selected.includes(role.id)}
                  disabled={isDisabled?.(role)}
                  onChange={(event) =>
                    onChange(
                      event.target.checked
                        ? [...selected, role.id]
                        : selected.filter((id) => id !== role.id)
                    )
                  }
                />
                <RoleDot color={role.color} />
                <span className="min-w-0 truncate">{role.name}</span>
              </label>
            ))}
          </div>
        )}
        {mayCreate && (
          <button
            ref={opener}
            type="button"
            onClick={() => setCreating(true)}
            className="flex w-full items-center gap-3 px-3 py-2.5 text-left text-sm text-muted-foreground transition-colors hover:bg-muted/40 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50"
          >
            <Plus className="h-4 w-4 shrink-0" />
            New role
          </button>
        )}
      </div>
      {mayCreate && (
        <NewRoleDialog
          open={creating}
          onOpenChange={setCreating}
          onCreated={(id) => {
            onChange([...selected, id])
            setCreated(id)
          }}
          // Without a trigger of its own, the dialog would drop focus on the
          // page behind both dialogs.
          onCloseAutoFocus={(event) => {
            event.preventDefault()
            opener.current?.focus()
          }}
        />
      )}
    </div>
  )
}

function NewRoleDialog({
  open,
  onOpenChange,
  onCreated,
  onCloseAutoFocus,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Called with the saved role's id, once the roles list holds it. */
  onCreated: (id: string) => void
  onCloseAutoFocus: (event: Event) => void
}) {
  const [busy, setBusy] = useState(false)
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!busy) onOpenChange(next)
      }}
    >
      <DialogContent
        className={cn(formDialogClassName, 'max-w-xl')}
        aria-describedby={undefined}
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <DialogHeader className="shrink-0">
          <DialogTitle>New role</DialogTitle>
        </DialogHeader>
        {/* Mounted with each opening, so it starts blank. */}
        <NewRoleForm
          busy={busy}
          onBusyChange={setBusy}
          onCancel={() => onOpenChange(false)}
          onCreated={(id) => {
            onCreated(id)
            onOpenChange(false)
          }}
        />
      </DialogContent>
    </Dialog>
  )
}

function NewRoleForm({
  busy,
  onBusyChange,
  onCancel,
  onCreated,
}: {
  busy: boolean
  onBusyChange: (busy: boolean) => void
  onCancel: () => void
  onCreated: (id: string) => void
}) {
  const { user: actor } = usePermissions()
  const refreshRoles = useAccountRefresh('roles')
  const [draft, setDraft] = useState(blank)
  const [error, setError] = useState('')
  const positionProblem = rolePositionProblem(actor, draft.position)

  async function create() {
    if (busy || positionProblem) return
    onBusyChange(true)
    setError('')
    try {
      const id = await saveRole(null, false, draft)
      // The picker lists the new role before it is ticked.
      await refreshRoles()
      onCreated(id)
    } catch (cause) {
      setError(errorMessage(cause, 'Couldn’t save this role.'))
    }
    onBusyChange(false)
  }

  return (
    // react-doctor-disable-next-line react-doctor/no-prevent-default -- a client editor that saves through the API and keeps its draft when a save fails
    <form
      className="flex min-h-0 flex-1 flex-col"
      onSubmit={(event) => {
        event.preventDefault()
        // The dialog under this one is a form too, and React hands it the
        // events of what it renders, portal or not.
        event.stopPropagation()
        void create()
      }}
    >
      <div ref={scrollFadeRef} className={formDialogBodyClassName}>
        <RoleFields
          draft={draft}
          onChange={setDraft}
          disabled={busy}
          maxPosition={maxRolePosition(actor)}
          positionProblem={positionProblem}
        />
        <PermissionsEditor
          permissions={draft.permissions}
          editable
          busy={busy}
          canToggle={(permission) => canGrantPermissions(actor, [permission])}
          onToggle={(keys, enabled) =>
            setDraft((current) => withPermissions(current, keys, enabled))
          }
        />
      </div>
      {error && (
        <p role="alert" className="mt-4 shrink-0 text-sm text-destructive">
          {error}
        </p>
      )}
      <DialogFooter className={formDialogFooterClassName}>
        <Button
          type="button"
          variant="outline"
          onClick={onCancel}
          disabled={busy}
        >
          Cancel
        </Button>
        <Button type="submit" disabled={busy || Boolean(positionProblem)}>
          {busy ? 'Creating…' : 'Create role'}
        </Button>
      </DialogFooter>
    </form>
  )
}
