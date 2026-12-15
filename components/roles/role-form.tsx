'use client'

import { type RefObject, useState } from 'react'

import { ChevronDown, Search, Shield } from 'lucide-react'

import {
  colorSwatchClassName,
  numberFieldClassName,
} from '@/components/shared/form-styles'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { cardTitleClassName } from '@/components/ui/card'
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'

import { PERMISSION_GROUPS } from '@/lib/permissions/catalog'
import { ROLE_LIMITS } from '@/lib/permissions/policy'
import { cn } from '@/lib/utils'

import type { Draft } from './role-editor'

/**
 * A role's name, color, description and position: the fields the Roles page
 * and the New role dialog share.
 */
export function RoleFields({
  draft,
  onChange,
  isEveryone = false,
  disabled,
  maxPosition,
  positionProblem,
  nameRef,
}: {
  draft: Draft
  onChange: (draft: Draft) => void
  /** Everyone keeps its name and has no position. */
  isEveryone?: boolean
  disabled: boolean
  maxPosition: number
  positionProblem: string | null
  nameRef?: RefObject<HTMLInputElement | null>
}) {
  return (
    <fieldset
      disabled={disabled}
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
          onChange={(event) => onChange({ ...draft, name: event.target.value })}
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
          <span className="font-normal text-muted-foreground">(optional)</span>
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
              'Higher numbers rank first. Only administrators can manage roles at or above their own rank.'}
          </p>
        </div>
      )}
    </fieldset>
  )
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

type PermissionGroupView = ReturnType<typeof permissionGroups>[number]

/**
 * The permissions a role grants, in searchable groups. Remount it (a new
 * `key`) to clear its search and close its groups.
 */
export function PermissionsEditor({
  permissions,
  editable,
  busy,
  canToggle,
  onToggle,
}: {
  permissions: readonly string[]
  editable: boolean
  busy: boolean
  canToggle: (permission: string) => boolean
  onToggle: (keys: string[], enabled: boolean) => void
}) {
  const [query, setQuery] = useState('')
  const [expandedGroups, setExpandedGroups] = useState<string[]>([])
  const search = query.trim().toLowerCase()
  const granted = new Set(permissions)
  const administrator = granted.has('administrator')
  const groups = permissionGroups(granted, search)
  const expanded = new Set(expandedGroups)
  return (
    <section className="space-y-4">
      <PermissionsHeader
        administrator={administrator}
        grantedCount={permissions.length}
        query={query}
        onQueryChange={setQuery}
        noMatches={groups.length === 0}
      />
      {groups.map((group) => (
        <PermissionGroup
          key={group.id}
          group={group}
          search={search}
          expanded={expanded.has(group.id)}
          onExpandedChange={(open) =>
            setExpandedGroups((previous) =>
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
          <h2 className={cardTitleClassName}>Permissions</h2>
          <p className="mt-1 text-sm tabular-nums text-muted-foreground">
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
            // Enter here is a search, not the form's save.
            onKeyDown={(event) => {
              if (event.key === 'Enter') event.preventDefault()
            }}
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
              Administrator grants full access.
            </strong>{' '}
            Other switches can’t limit it. Grant it only to trusted
            administrators.
          </AlertDescription>
        </Alert>
      )}
      {noMatches && (
        <p className="py-8 text-center text-sm text-muted-foreground">
          No matching permissions. Try a shorter search.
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
