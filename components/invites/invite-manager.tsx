'use client'

import { type FormEvent, useEffect, useRef, useState } from 'react'

import { type UseQueryResult } from '@tanstack/react-query'
import { formatDistanceToNow } from 'date-fns'
import {
  AlertCircle,
  Check,
  Copy,
  InfoIcon,
  Link2,
  Plus,
  RefreshCw,
  Share2,
  TriangleAlert,
} from 'lucide-react'

import { useAppearance } from '@/components/providers/appearance-context'
import { RoleBadges } from '@/components/roles/role-badges'
import { RolePicker } from '@/components/roles/role-picker'
import {
  destructiveActionClassName,
  formDialogBodyClassName,
  formDialogClassName,
  formDialogFooterClassName,
} from '@/components/shared/form-styles'
import { MetaLine } from '@/components/shared/meta-line'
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
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { CardDescription } from '@/components/ui/card'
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

import { apiRequest } from '@/lib/client/request'
import {
  INVITE_NOTE_MAX,
  type InvitePolicyView,
  type InviteStatus,
  type InviteView,
  describeUses,
  expiryOptionsFor,
  inviteUrl,
  usesOptionsFor,
} from '@/lib/invites/policy'
import { canGrantRole } from '@/lib/permissions/policy'
import { cn } from '@/lib/utils'
import { scrollFadeRef } from '@/lib/utils/scroll-fade'

import { SessionScoped, useAccountQuery } from '@/hooks/use-account-query'
import { useNewIntent } from '@/hooks/use-new-intent'
import { usePermissions } from '@/hooks/use-permissions'
import { type ListedRole, useRoles } from '@/hooks/use-roles'
import { useToast } from '@/hooks/use-toast'

type ListResponse = {
  invites: InviteView[]
  pagination: { total: number; pageCount: number; page: number; limit: number }
  policy: InvitePolicyView
}
type Scope = 'mine' | 'all'
type StatusFilter = 'active' | 'ended' | 'all'

const INVITES_FAILED = 'Invites are unavailable. Try again.'

const statusVariants = {
  active: 'success',
  paused: 'warning',
  used: 'neutral',
  expired: 'neutral',
  revoked: 'danger',
} as const satisfies Record<InviteStatus, string>
const statusLabels: Record<InviteStatus, string> = {
  active: 'Active',
  paused: 'Paused',
  used: 'Used up',
  expired: 'Expired',
  revoked: 'Revoked',
}

function StatusPill({ status }: { status: InviteStatus }) {
  return <Badge variant={statusVariants[status]}>{statusLabels[status]}</Badge>
}

function absolute(value: string) {
  return new Date(value).toLocaleString(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  })
}

function lifetime(invite: InviteView) {
  if (invite.revokedAt)
    return `Revoked ${formatDistanceToNow(new Date(invite.revokedAt), { addSuffix: true })}`
  if (!invite.expiresAt) return 'Never expires'
  const expires = new Date(invite.expiresAt)
  return `${expires <= new Date() ? 'Expired' : 'Expires'} ${formatDistanceToNow(expires, { addSuffix: true })}`
}

function usage(invite: InviteView) {
  return invite.maxUses === null
    ? [
        `${invite.uses} ${invite.uses === 1 ? 'person' : 'people'} joined`,
        'no use limit',
      ]
    : [
        `${invite.uses} of ${invite.maxUses} ${invite.maxUses === 1 ? 'use' : 'uses'}`,
      ]
}

/** Remounts per account and browser session so another account's invites never flash. */
export function InviteManager({ context }: { context: 'profile' | 'users' }) {
  return (
    <SessionScoped>
      {({ userId }) => <InviteWorkspace userId={userId} context={context} />}
    </SessionScoped>
  )
}

function InviteWorkspace({
  userId,
  context,
}: {
  userId: string
  context: 'profile' | 'users'
}) {
  const { can } = usePermissions()
  const { toast } = useToast()
  const manageAll = context === 'users' && can('invites.manage')
  const [scope, setScope] = useState<Scope>(manageAll ? 'all' : 'mine')
  const [status, setStatus] = useState<StatusFilter>('active')
  const [page, setPage] = useState(1)
  const [creating, setCreating] = useState(false)
  const [revoking, setRevoking] = useState<InviteView | null>(null)
  const [busy, setBusy] = useState(false)
  const lifecycle = useRef<AbortController | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    lifecycle.current = controller
    return () => {
      controller.abort()
      if (lifecycle.current === controller) lifecycle.current = null
    }
  }, [])
  const list = useAccountQuery<ListResponse>(
    'invites',
    `/api/invites?scope=${scope}&status=${status}&page=${page}&limit=20`,
    {
      fallback: INVITES_FAILED,
      placeholderData: (previous) => previous,
      refetchOnWindowFocus: true,
    }
  )
  const policy = list.data?.policy
  const limits = policy?.limits ?? null
  const atLimit = Boolean(
    limits && policy && policy.activeCount >= limits.activeInvites
  )
  // Search and links elsewhere start an invite with `?new=invite`. Once the
  // policy is known the request is answered, opened or not, so nothing opens
  // on its own later, when an invite ends and there is room again.
  useNewIntent(
    'invite',
    () => {
      if (policy?.canCreate && !atLimit) setCreating(true)
    },
    !!policy
  )

  function revoke() {
    const controller = lifecycle.current
    if (!revoking || busy || !controller || controller.signal.aborted) return
    const active = () =>
      lifecycle.current === controller && !controller.signal.aborted
    setBusy(true)
    void apiRequest(`/api/invites/${encodeURIComponent(revoking.id)}`, {
      method: 'DELETE',
      signal: controller.signal,
      fallback: INVITES_FAILED,
    })
      .then(async () => {
        if (!active()) return
        setRevoking(null)
        toast({
          title: 'Invite revoked',
        })
        await list.refetch()
      })
      .catch((error: unknown) => {
        if (!active()) return
        toast({
          title: 'Couldn’t revoke the invite',
          description:
            error instanceof Error ? error.message : 'Please try again.',
          variant: 'destructive',
        })
      })
      .finally(() => {
        if (active()) setBusy(false)
      })
  }

  async function copy(invite: InviteView) {
    if (!invite.token) return
    try {
      await navigator.clipboard.writeText(
        inviteUrl(window.location.origin, invite.token)
      )
      toast({ title: 'Invite link copied' })
    } catch {
      toast({
        title: 'Couldn’t copy the link',
        description: 'Your browser blocked clipboard access.',
        variant: 'destructive',
      })
    }
  }

  return (
    <div className="space-y-5">
      {/* The card header used on the other tabs: a plain title, the card
          description below it, actions at the top right (after the
          description on phones), and 24px to the content. */}
      <InviteHeader
        canCreate={!!policy?.canCreate}
        atLimit={atLimit}
        fetching={list.isFetching}
        onCreate={() => setCreating(true)}
        onRefresh={() => void list.refetch()}
      />

      {limits && policy && (
        <InviteLimits policy={policy} limits={limits} atLimit={atLimit} />
      )}

      <InviteFilters
        manageAll={manageAll}
        scope={scope}
        status={status}
        onScopeChange={(value) => {
          setScope(value)
          setPage(1)
        }}
        onStatusChange={(value) => {
          setStatus(value)
          setPage(1)
        }}
      />

      <InviteList
        list={list}
        status={status}
        canCreate={!!policy?.canCreate}
        scope={scope}
        userId={userId}
        busy={busy}
        onRetry={() => void list.refetch()}
        onCopy={(invite) => void copy(invite)}
        onRevoke={setRevoking}
        onPage={setPage}
      />

      {policy?.canCreate && (
        <CreateInviteDialog
          open={creating}
          onOpenChange={setCreating}
          policy={policy}
          onCreated={() => {
            setStatus('active')
            setPage(1)
            void list.refetch()
          }}
        />
      )}

      <RevokeInviteDialog
        revoking={revoking}
        busy={busy}
        onCancel={() => setRevoking(null)}
        onConfirm={revoke}
      />
    </div>
  )
}

function CreateInviteDialog({
  open,
  onOpenChange,
  policy,
  onCreated,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  policy: InvitePolicyView
  onCreated: () => void
}) {
  const { user } = usePermissions()
  const { brand } = useAppearance()
  const expiryOptions = expiryOptionsFor(policy.limits)
  const usesOptions = usesOptionsFor(policy.limits)
  const defaultExpiry =
    [...expiryOptions]
      .reverse()
      .find((option) => option.hours !== null && option.hours <= 168)?.hours ??
    expiryOptions[0].hours
  const [note, setNote] = useState('')
  const [uses, setUses] = useState(String(usesOptions[0]))
  const [expiry, setExpiry] = useState(String(defaultExpiry))
  const [roleIds, setRoleIds] = useState<string[]>([])
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [created, setCreated] = useState<InviteView | null>(null)
  const [link, setLink] = useState('')
  const [copied, setCopied] = useState(false)
  const roles = useRoles({ enabled: open && policy.canGrantRoles })
  const grantable = (roles.data?.roles ?? []).filter((role) =>
    canGrantRole(user, role)
  )
  const chosen = new Set(roleIds)
  const grantsAdministrator = grantable.some(
    (role) => chosen.has(role.id) && role.permissions.includes('administrator')
  )

  function reset() {
    setNote('')
    setUses(String(usesOptions[0]))
    setExpiry(String(defaultExpiry))
    setRoleIds([])
    setError('')
    setCreated(null)
    setLink('')
    setCopied(false)
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setSaving(true)
    setError('')
    try {
      const result = await apiRequest<{ invite: InviteView }>('/api/invites', {
        body: {
          note,
          maxUses: uses === 'unlimited' ? null : Number(uses),
          expiresInHours: expiry === 'never' ? null : Number(expiry),
          roleIds,
        },
        fallback: INVITES_FAILED,
      })
      setCreated(result.invite)
      setLink(
        result.invite.token
          ? inviteUrl(window.location.origin, result.invite.token)
          : ''
      )
      onCreated()
    } catch (error) {
      setError(
        error instanceof Error ? error.message : 'Could not create the invite.'
      )
    }
    setSaving(false)
  }

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(link)
      setCopied(true)
    } catch {
      setError('Your browser blocked clipboard access. Select and copy it.')
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (saving) return
        onOpenChange(next)
        if (!next) reset()
      }}
    >
      {/* The form keeps its actions in view while the fields scroll; the
          short result view scrolls as a whole, like other dialogs. */}
      {/* Only the result view has a description. */}
      <DialogContent
        className={created ? undefined : formDialogClassName}
        {...(created ? {} : { 'aria-describedby': undefined })}
      >
        {created ? (
          <CreatedInvite
            created={created}
            link={link}
            copied={copied}
            error={error}
            brandName={brand.name}
            onCopy={() => void copyLink()}
            onDone={() => {
              onOpenChange(false)
              reset()
            }}
          />
        ) : (
          <InviteForm
            policy={policy}
            note={note}
            onNoteChange={setNote}
            uses={uses}
            onUsesChange={setUses}
            usesOptions={usesOptions}
            expiry={expiry}
            onExpiryChange={setExpiry}
            expiryOptions={expiryOptions}
            roles={roles}
            grantable={grantable}
            roleIds={roleIds}
            onRoleIdsChange={setRoleIds}
            grantsAdministrator={grantsAdministrator}
            error={error}
            saving={saving}
            onSubmit={submit}
            onCancel={() => {
              onOpenChange(false)
              reset()
            }}
          />
        )}
      </DialogContent>
    </Dialog>
  )
}

function InviteHeader({
  canCreate,
  atLimit,
  fetching,
  onCreate,
  onRefresh,
}: {
  canCreate: boolean
  atLimit: boolean
  fetching: boolean
  onCreate: () => void
  onRefresh: () => void
}) {
  return (
    <div className="flex flex-col gap-3 pb-1 sm:flex-row sm:items-start sm:justify-between">
      <div className="min-w-0 space-y-1.5">
        <h2 className="font-semibold leading-none tracking-tight">
          Invite links
        </h2>
        <CardDescription className="max-w-xl">
          Anyone with an active link can create an account, even while
          registration is closed. Links stop working when they are used up,
          expire, or are revoked.
        </CardDescription>
      </div>
      <div className="flex shrink-0 flex-wrap gap-2 self-start">
        {canCreate && (
          <Button onClick={onCreate} disabled={atLimit}>
            <Plus aria-hidden="true" />
            New invite
          </Button>
        )}
        <Button
          variant="outline"
          onClick={onRefresh}
          disabled={fetching}
          aria-label="Refresh invites"
        >
          <RefreshCw
            className={cn(fetching && 'animate-spin')}
            aria-hidden="true"
          />
          Refresh
        </Button>
      </div>
    </div>
  )
}

function InviteLimits({
  policy,
  limits,
  atLimit,
}: {
  policy: InvitePolicyView
  limits: NonNullable<InvitePolicyView['limits']>
  atLimit: boolean
}) {
  return (
    <Alert
      variant={atLimit ? 'warning' : 'info'}
      role="status"
      data-testid="invite-limits"
    >
      {atLimit ? (
        <TriangleAlert aria-hidden="true" />
      ) : (
        <InfoIcon aria-hidden="true" />
      )}
      <AlertDescription>
        {atLimit
          ? `You have ${policy.activeCount} active ${policy.activeCount === 1 ? 'invite' : 'invites'}, the most you can have at once. Revoke one or wait for one to be used or expire.`
          : `You can have up to ${limits.activeInvites} active ${limits.activeInvites === 1 ? 'invite' : 'invites'} (${policy.activeCount} now).`}{' '}
        Each link works{' '}
        {limits.usesPerInvite === 1
          ? 'once'
          : `up to ${limits.usesPerInvite} times`}{' '}
        and expires within {limits.lifetimeDays}{' '}
        {limits.lifetimeDays === 1 ? 'day' : 'days'}.
      </AlertDescription>
    </Alert>
  )
}

function InviteFilters({
  manageAll,
  scope,
  status,
  onScopeChange,
  onStatusChange,
}: {
  manageAll: boolean
  scope: Scope
  status: StatusFilter
  onScopeChange: (scope: Scope) => void
  onStatusChange: (status: StatusFilter) => void
}) {
  return (
    <div className="flex flex-wrap items-end gap-3">
      {manageAll && (
        <div className="w-full space-y-2 sm:w-44">
          <Label htmlFor="invite-scope">Created by</Label>
          <Select
            value={scope}
            onValueChange={(value) => onScopeChange(value as Scope)}
          >
            <SelectTrigger id="invite-scope">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Anyone</SelectItem>
              <SelectItem value="mine">Me</SelectItem>
            </SelectContent>
          </Select>
        </div>
      )}
      <div className="w-full space-y-2 sm:w-44">
        <Label htmlFor="invite-status">Show</Label>
        <Select
          value={status}
          onValueChange={(value) => onStatusChange(value as StatusFilter)}
        >
          <SelectTrigger id="invite-status">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="active">Active invites</SelectItem>
            <SelectItem value="ended">Ended invites</SelectItem>
            <SelectItem value="all">All invites</SelectItem>
          </SelectContent>
        </Select>
      </div>
    </div>
  )
}

function EmptyInvites({
  status,
  canCreate,
}: {
  status: StatusFilter
  canCreate: boolean
}) {
  return (
    <div className="rounded-xl border border-dashed p-8 text-center">
      <Link2
        className="mx-auto mb-3 h-6 w-6 text-muted-foreground"
        aria-hidden="true"
      />
      <p className="text-sm font-medium">
        {status === 'ended' ? 'No ended invites' : 'No invites yet'}
      </p>
      {(status === 'ended' || !canCreate) && (
        <p className="mt-1 text-sm text-muted-foreground">
          {status === 'ended'
            ? 'Used, expired, and revoked invites appear here.'
            : 'Invites people create will appear here.'}
        </p>
      )}
    </div>
  )
}

/** How much the invite was used and when it ends. */
function usageItems(invite: InviteView) {
  return [
    ...usage(invite).map((text, index) => ({
      key: `usage-${index}`,
      text,
    })),
    {
      key: 'lifetime',
      text: lifetime(invite),
      title: invite.revokedAt
        ? absolute(invite.revokedAt)
        : invite.expiresAt
          ? absolute(invite.expiresAt)
          : undefined,
    },
  ]
}

/** Who created the invite (when listing everyone's) and when. */
function creationItems(
  invite: InviteView,
  showCreator: boolean,
  userId: string
) {
  return [
    ...(showCreator
      ? [
          {
            key: 'creator',
            text: `Created by ${invite.creator.id === userId ? 'you' : invite.creator.name || 'a deleted account'}`,
            wrap: true,
          },
        ]
      : []),
    {
      key: 'created',
      text: `Created ${formatDistanceToNow(new Date(invite.createdAt), {
        addSuffix: true,
      })}`,
      title: absolute(invite.createdAt),
    },
  ]
}

function JoinedMembers({ invite }: { invite: InviteView }) {
  return (
    <p className="text-xs text-muted-foreground">
      Joined:{' '}
      {invite.members
        .map((member) => member.name || 'Unnamed account')
        .join(', ')}
      {invite.memberCount > invite.members.length &&
        ` and ${invite.memberCount - invite.members.length} more`}
    </p>
  )
}

function InviteRow({
  invite,
  scope,
  userId,
  busy,
  onCopy,
  onRevoke,
}: {
  invite: InviteView
  scope: Scope
  userId: string
  busy: boolean
  onCopy: () => void
  onRevoke: () => void
}) {
  return (
    <li className="flex flex-col gap-4 rounded-xl border bg-muted/30 p-4 sm:flex-row sm:items-start sm:justify-between">
      <div className="min-w-0 space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="truncate text-sm font-medium">
            {invite.note || 'Invite link'}
          </span>
          <StatusPill status={invite.status} />
        </div>
        <MetaLine
          className="text-xs text-muted-foreground"
          items={usageItems(invite)}
        />
        {invite.status === 'paused' && (
          <p className="text-xs text-warning">
            Paused because its creator can no longer invite people or grant its
            roles. It resumes if that access returns.
          </p>
        )}
        {/* A long creator name may wrap; "Created …" stays whole. */}
        <MetaLine
          className="text-xs text-muted-foreground"
          items={creationItems(invite, scope === 'all', userId)}
        />
        {invite.roles.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span>Grants</span>
            <RoleBadges roles={invite.roles} />
          </div>
        )}
        {invite.memberCount > 0 && <JoinedMembers invite={invite} />}
      </div>
      <div className="flex shrink-0 flex-wrap gap-2 self-start">
        {invite.token && (
          <Button
            variant="outline"
            size="sm"
            onClick={onCopy}
            aria-label={`Copy link for ${invite.note || 'invite'}`}
          >
            <Copy aria-hidden="true" />
            Copy link
          </Button>
        )}
        {invite.canRevoke && (
          <Button
            variant="outline"
            size="sm"
            className="text-destructive hover:bg-danger/10 hover:text-destructive"
            onClick={onRevoke}
            disabled={busy}
            aria-label={`Revoke ${invite.note || 'invite'}`}
          >
            Revoke
          </Button>
        )}
      </div>
    </li>
  )
}

function InvitePager({
  pagination,
  fetching,
  onPage,
}: {
  pagination: ListResponse['pagination']
  fetching: boolean
  onPage: (page: number) => void
}) {
  return (
    <nav
      aria-label="Invite pages"
      className="flex items-center justify-between gap-3 text-sm"
    >
      <Button
        variant="outline"
        size="sm"
        disabled={pagination.page <= 1 || fetching}
        onClick={() => onPage(pagination.page - 1)}
      >
        Previous
      </Button>
      <span className="text-muted-foreground">
        Page {pagination.page} of {pagination.pageCount}
      </span>
      <Button
        variant="outline"
        size="sm"
        disabled={pagination.page >= pagination.pageCount || fetching}
        onClick={() => onPage(pagination.page + 1)}
      >
        Next
      </Button>
    </nav>
  )
}

function RevokeInviteDialog({
  revoking,
  busy,
  onCancel,
  onConfirm,
}: {
  revoking: InviteView | null
  busy: boolean
  onCancel: () => void
  onConfirm: () => void
}) {
  return (
    <AlertDialog
      open={Boolean(revoking)}
      onOpenChange={(open) => !open && !busy && onCancel()}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Revoke this invite?</AlertDialogTitle>
          <AlertDialogDescription className="break-words">
            {revoking?.note ? (
              <span className="font-medium text-foreground">
                “{revoking.note}”
              </span>
            ) : (
              'This link'
            )}{' '}
            stops working immediately. Accounts that already joined with it are
            not affected.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            onClick={(event) => {
              event.preventDefault()
              onConfirm()
            }}
            disabled={busy}
            className={destructiveActionClassName}
          >
            {busy ? 'Revoking…' : 'Revoke invite'}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

function CreatedInvite({
  created,
  link,
  copied,
  error,
  brandName,
  onCopy,
  onDone,
}: {
  created: InviteView
  link: string
  copied: boolean
  error: string
  brandName: string
  onCopy: () => void
  onDone: () => void
}) {
  return (
    <>
      <DialogHeader>
        <DialogTitle>Your invite link is ready</DialogTitle>
        <DialogDescription>
          You can copy it again from the invite list while it’s active.
        </DialogDescription>
      </DialogHeader>
      <div className="space-y-3">
        <Label htmlFor="created-invite-link">Invite link</Label>
        <div className="flex flex-col gap-2 sm:flex-row">
          <Input
            id="created-invite-link"
            readOnly
            value={link}
            onFocus={(event) => event.currentTarget.select()}
            className="font-mono text-xs"
          />
          <Button onClick={onCopy} className="shrink-0">
            {copied ? (
              <Check className="h-4 w-4" aria-hidden="true" />
            ) : (
              <Copy className="h-4 w-4" aria-hidden="true" />
            )}
            {copied ? 'Copied' : 'Copy link'}
          </Button>
        </div>
        <MetaLine
          className="text-sm text-muted-foreground"
          items={[
            { key: 'uses', text: describeUses(created.maxUses) },
            {
              key: 'expires',
              text: created.expiresAt
                ? `Expires ${absolute(created.expiresAt)}`
                : 'Never expires',
            },
            ...(created.roles.length > 0
              ? [
                  {
                    key: 'roles',
                    text: `Grants ${created.roles.map((role) => role.name).join(', ')}`,
                    wrap: true,
                  },
                ]
              : []),
          ]}
        />
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
      </div>
      <DialogFooter>
        {typeof navigator !== 'undefined' &&
          typeof navigator.share === 'function' && (
            <Button
              variant="outline"
              onClick={() =>
                void navigator
                  .share({ title: `Join ${brandName}`, url: link })
                  .catch(() => {})
              }
            >
              <Share2 className="h-4 w-4" aria-hidden="true" />
              Share…
            </Button>
          )}
        <Button onClick={onDone}>Done</Button>
      </DialogFooter>
    </>
  )
}

function InviteForm({
  policy,
  note,
  onNoteChange,
  uses,
  onUsesChange,
  usesOptions,
  expiry,
  onExpiryChange,
  expiryOptions,
  roles,
  grantable,
  roleIds,
  onRoleIdsChange,
  grantsAdministrator,
  error,
  saving,
  onSubmit,
  onCancel,
}: {
  policy: InvitePolicyView
  note: string
  onNoteChange: (note: string) => void
  uses: string
  onUsesChange: (uses: string) => void
  usesOptions: ReturnType<typeof usesOptionsFor>
  expiry: string
  onExpiryChange: (expiry: string) => void
  expiryOptions: ReturnType<typeof expiryOptionsFor>
  roles: ReturnType<typeof useRoles>
  grantable: ListedRole[]
  roleIds: string[]
  onRoleIdsChange: (roleIds: string[]) => void
  grantsAdministrator: boolean
  error: string
  saving: boolean
  onSubmit: (event: FormEvent<HTMLFormElement>) => void
  onCancel: () => void
}) {
  return (
    <>
      <DialogHeader className="shrink-0">
        <DialogTitle>New invite</DialogTitle>
      </DialogHeader>
      <form onSubmit={onSubmit} className="flex min-h-0 flex-1 flex-col">
        <div ref={scrollFadeRef} className={formDialogBodyClassName}>
          <div className="space-y-2">
            <Label htmlFor="invite-note">
              Note{' '}
              <span className="font-normal text-muted-foreground">
                (optional)
              </span>
            </Label>
            <Input
              id="invite-note"
              value={note}
              onChange={(event) => onNoteChange(event.target.value)}
              maxLength={INVITE_NOTE_MAX}
              placeholder="Who is this for?"
              autoComplete="off"
            />
            <p className="text-pretty text-xs text-muted-foreground">
              Only you and invite managers see this note.
            </p>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="invite-uses">Uses</Label>
              <Select value={uses} onValueChange={onUsesChange}>
                <SelectTrigger id="invite-uses">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {usesOptions.map((option) => (
                    <SelectItem
                      key={String(option)}
                      value={option === null ? 'unlimited' : String(option)}
                    >
                      {option === null
                        ? 'No limit'
                        : option === 1
                          ? '1 person'
                          : `${option} people`}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label htmlFor="invite-expiry">Expires after</Label>
              <Select value={expiry} onValueChange={onExpiryChange}>
                <SelectTrigger id="invite-expiry">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {expiryOptions.map((option) => (
                    <SelectItem
                      key={String(option.hours)}
                      value={
                        option.hours === null ? 'never' : String(option.hours)
                      }
                    >
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          {policy.canGrantRoles && (
            <fieldset className="space-y-2">
              <legend className="text-sm font-medium">
                Roles for new accounts
              </legend>
              <p className="text-pretty text-xs text-muted-foreground">
                Everyone applies automatically. Add roles only for people who
                need more access.
              </p>
              {roles.isPending && (
                <p className="text-sm text-muted-foreground">Loading roles…</p>
              )}
              {roles.isError && (
                <p role="alert" className="text-sm text-destructive">
                  {roles.error.message}
                </p>
              )}
              {roles.isSuccess && grantable.length === 0 && (
                <p className="text-sm text-muted-foreground">
                  No additional roles you can grant.
                </p>
              )}
              <RolePicker
                roles={grantable}
                selected={roleIds}
                onChange={onRoleIdsChange}
              />
              {grantsAdministrator && (
                <Alert variant="destructive">
                  <TriangleAlert aria-hidden="true" />
                  <AlertDescription>
                    Anyone who uses this link becomes a full administrator of
                    this instance. Prefer a single-use link with a short expiry.
                  </AlertDescription>
                </Alert>
              )}
            </fieldset>
          )}
        </div>
        {/* Outside the scrolling fields, so it shows wherever they're
            scrolled to. */}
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
            disabled={saving}
          >
            Cancel
          </Button>
          <Button type="submit" disabled={saving}>
            {saving ? 'Creating…' : 'Create invite'}
          </Button>
        </DialogFooter>
      </form>
    </>
  )
}

function InviteList({
  list,
  status,
  canCreate,
  scope,
  userId,
  busy,
  onRetry,
  onCopy,
  onRevoke,
  onPage,
}: {
  list: UseQueryResult<ListResponse>
  status: StatusFilter
  canCreate: boolean
  scope: Scope
  userId: string
  busy: boolean
  onRetry: () => void
  onCopy: (invite: InviteView) => void
  onRevoke: (invite: InviteView) => void
  onPage: (page: number) => void
}) {
  const invites = list.data?.invites ?? []
  const pagination = list.data?.pagination
  return (
    <>
      {list.isPending && (
        <p role="status" className="text-sm text-muted-foreground">
          Loading invites…
        </p>
      )}
      {list.isError && (
        <Alert variant="destructive">
          <AlertCircle aria-hidden="true" />
          <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
            <span>{list.error.message}</span>
            <Button variant="outline" size="sm" onClick={onRetry}>
              Try again
            </Button>
          </AlertDescription>
        </Alert>
      )}
      {list.isSuccess && invites.length === 0 && (
        <EmptyInvites status={status} canCreate={canCreate} />
      )}
      {invites.length > 0 && (
        <ul className="space-y-3" aria-label="Invites">
          {invites.map((invite) => (
            <InviteRow
              key={invite.id}
              invite={invite}
              scope={scope}
              userId={userId}
              busy={busy}
              onCopy={() => onCopy(invite)}
              onRevoke={() => onRevoke(invite)}
            />
          ))}
        </ul>
      )}
      {pagination && pagination.pageCount > 1 && (
        <InvitePager
          pagination={pagination}
          fetching={list.isFetching}
          onPage={onPage}
        />
      )}
    </>
  )
}
