'use client'

import { useEffect, useRef, useState } from 'react'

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
import type { RoleSummary } from '@/lib/permissions/catalog'
import { canGrantPermissions } from '@/lib/permissions/policy'
import { cn } from '@/lib/utils'
import { scrollFadeRef } from '@/lib/utils/scroll-fade'

import { useAccountRefresh } from '@/hooks/use-account-query'
import { usePermissions } from '@/hooks/use-permissions'

import { RoleChecklist } from './role-badges'
import {
  blank,
  canCreateRole,
  maxRolePosition,
  rolePositionProblem,
  saveRole,
  withPermissions,
} from './role-editor'
import { PermissionsEditor, RoleFields } from './role-form'

type PickedRole = Pick<RoleSummary, 'id' | 'name' | 'color'>

const ROLE_NOT_SAVED = 'Couldn’t save this role.'

/**
 * The roles to give an account or an invite. People who may create roles get
 * "New role" at the end of the list: it opens the role editor over whatever
 * holds the picker, and the role it saves is ticked when it closes.
 */
export function RolePicker<Role extends PickedRole>({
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
  const opener = useRef<HTMLButtonElement | null>(null)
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
      <RoleChecklist
        roles={roles}
        selected={selected}
        onChange={onChange}
        isDisabled={isDisabled}
        onCreate={
          mayCreate
            ? (button) => {
                opener.current = button
                setCreating(true)
              }
            : undefined
        }
      />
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
    let id: string | undefined
    let failure = ''
    try {
      id = await saveRole(null, false, draft)
      // The picker lists the new role before it is ticked.
      if (id) await refreshRoles()
    } catch (cause) {
      failure = errorMessage(cause, ROLE_NOT_SAVED)
    }
    onBusyChange(false)
    if (id && !failure) onCreated(id)
    else setError(failure || ROLE_NOT_SAVED)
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
