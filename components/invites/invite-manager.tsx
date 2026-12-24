import { type FormEvent, useRef, useState } from 'react'

import { type UseQueryResult } from '@tanstack/react-query'
import { formatDistanceToNow } from 'date-fns'
import {
  AlertCircle,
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
import { FormError } from '@/components/shared/form-error'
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
import { CardDescription, CardTitle } from '@/components/ui/card'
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
} from '@/lib/invites/rules'
import { canGrantRole } from '@/lib/permissions/policy'
import { cn } from '@/lib/utils'
import { scrollFadeRef } from '@/lib/utils/scroll-fade'

import { SessionScoped, useAccountQuery } from '@/hooks/use-account-query'
import { useNewIntent } from '@/hooks/use-new-intent'
import { usePermissions } from '@/hooks/use-permissions'
import { useRoles } from '@/hooks/use-roles'
import { useToast } from '@/hooks/use-toast'

type ListResponse = {
  invites: InviteView[]
  pagination: { total: number; pageCount: number; page: number; limit: number }
  policy: InvitePolicyView
}
/** Only the answer to creating an invite is sure to carry its token. */
type CreatedInviteView = InviteView & { token: string }
type Scope = 'mine' | 'all'
type StatusFilter = 'active' | 'ended' | 'all'

const CREATE_FAILED = 'Couldn’t create the invite. Try again.'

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
  const list = useAccountQuery<ListResponse>(
    'invites',
    `/api/invites?scope=${scope}&status=${status}&page=${page}&limit=20`,
    {
      fallback: 'Couldn’t load invites. Try again.',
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

  async function revoke() {
    if (!revoking || busy) return
    setBusy(true)
    try {
      await apiRequest(`/api/invites/${encodeURIComponent(revoking.id)}`, {
        method: 'DELETE',
        fallback: 'Try again.',
      })
      setRevoking(null)
      toast({ title: 'Invite revoked' })
      await list.refetch()
    } catch (error) {
      toast({
        title: 'Couldn’t revoke the invite',
        description: error instanceof Error ? error.message : 'Try again.',
        variant: 'destructive',
      })
    }
    setBusy(false)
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
        context={context}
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
        onConfirm={() => void revoke()}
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
  const [saving, setSaving] = useState(false)
  const [created, setCreated] = useState<CreatedInviteView | null>(null)

  function close() {
    onOpenChange(false)
    setCreated(null)
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !next && !saving && close()}>
      {/* The form keeps its actions in view while the fields scroll; the
          short result view scrolls as a whole, like other dialogs. */}
      {/* Only the result view has a description. */}
      <DialogContent
        className={created ? undefined : formDialogClassName}
        {...(created ? {} : { 'aria-describedby': undefined })}
      >
        {created ? (
          <CreatedInvite created={created} onClose={close} />
        ) : (
          <InviteForm
            policy={policy}
            saving={saving}
            onSavingChange={setSaving}
            onCreated={(invite) => {
              setCreated(invite)
              onCreated()
            }}
            onCancel={close}
          />
        )}
      </DialogContent>
    </Dialog>
  )
}

function InviteHeader({
  context,
  canCreate,
  atLimit,
  fetching,
  onCreate,
  onRefresh,
}: {
  context: 'profile' | 'users'
  canCreate: boolean
  atLimit: boolean
  fetching: boolean
  onCreate: () => void
  onRefresh: () => void
}) {
  return (
    <div className="flex flex-col gap-3 pb-1 sm:flex-row sm:items-start sm:justify-between">
      <div className="min-w-0 space-y-1.5">
        <CardTitle as={context === 'profile' ? 'h3' : 'h2'}>
          Invite links
        </CardTitle>
        <CardDescription className="max-w-xl">
          Anyone with an active link can join, even when registration is closed.
          Links end when used up, expired or revoked.
        </CardDescription>
      </div>
      <div className="flex shrink-0 flex-wrap gap-2 self-start">
        {canCreate && (
          <Button onClick={onCreate} disabled={atLimit}>
            <Plus />
            New invite
          </Button>
        )}
        <Button
          variant="outline"
          onClick={onRefresh}
          disabled={fetching}
          aria-label="Refresh invites"
        >
          <RefreshCw className={cn(fetching && 'animate-spin')} />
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
    <Alert variant={atLimit ? 'warning' : 'info'} role="status">
      {atLimit ? <TriangleAlert /> : <InfoIcon />}
      <AlertDescription>
        {atLimit
          ? `You’ve reached the limit of ${policy.activeCount} active ${policy.activeCount === 1 ? 'invite' : 'invites'}. Revoke one or wait for a link to expire or run out of uses.`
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
      <Link2 className="mx-auto mb-3 h-6 w-6 text-muted-foreground" />
      <p className="text-sm font-medium">
        {status === 'ended' ? 'No ended invites' : 'No invites yet'}
      </p>
      {(status === 'ended' || !canCreate) && (
        <p className="mt-1 text-sm text-muted-foreground">
          {status === 'ended'
            ? 'Used, expired, and revoked invites appear here.'
            : 'Ask someone with Create invites to make a link.'}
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
          <span className="min-w-0 break-words text-sm font-semibold">
            {invite.note || 'Invite link'}
          </span>
          <StatusPill status={invite.status} />
        </div>
        <MetaLine
          className="text-xs tabular-nums text-muted-foreground"
          items={usageItems(invite)}
        />
        {invite.status === 'paused' && (
          <p className="max-w-prose text-pretty text-sm text-warning">
            The creator can’t invite people or grant these roles. The link
            resumes if access returns before it expires.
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
            <Copy />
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
            stops working immediately. Existing accounts keep their access.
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
  onClose,
}: {
  created: CreatedInviteView
  onClose: () => void
}) {
  const { brand } = useAppearance()
  const { toast } = useToast()
  const [error, setError] = useState('')
  const linkRef = useRef<HTMLInputElement>(null)
  const link = inviteUrl(window.location.origin, created.token)

  async function copy() {
    try {
      await navigator.clipboard.writeText(link)
      // A late clipboard result must not close a subsequent invite.
      if (!linkRef.current) return
      onClose()
      toast({ title: 'Invite link copied' })
    } catch {
      setError('Your browser blocked clipboard access. Select and copy it.')
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>Your invite link is ready</DialogTitle>
        <DialogDescription>
          Copy it again from the list while it’s active or paused.
        </DialogDescription>
      </DialogHeader>
      <div className="space-y-3">
        <Label htmlFor="created-invite-link">Invite link</Label>
        <Input
          ref={linkRef}
          id="created-invite-link"
          readOnly
          value={link}
          onFocus={(event) => event.currentTarget.select()}
          className="font-mono text-xs"
        />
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
        <FormError error={error} />
      </div>
      <DialogFooter>
        {typeof navigator.share === 'function' && (
          <Button
            variant="outline"
            onClick={() =>
              void navigator
                .share({ title: `Join ${brand.name}`, url: link })
                .catch(() => {})
            }
          >
            <Share2 className="h-4 w-4" />
            Share…
          </Button>
        )}
        <Button onClick={() => void copy()}>
          <Copy />
          Copy and close
        </Button>
      </DialogFooter>
    </>
  )
}

function InviteForm({
  policy,
  saving,
  onSavingChange,
  onCreated,
  onCancel,
}: {
  policy: InvitePolicyView
  saving: boolean
  onSavingChange: (saving: boolean) => void
  onCreated: (invite: CreatedInviteView) => void
  onCancel: () => void
}) {
  const { user } = usePermissions()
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
  const roles = useRoles({ enabled: policy.canGrantRoles })
  const grantable = (roles.data?.roles ?? []).filter((role) =>
    canGrantRole(user, role)
  )
  const chosen = new Set(roleIds)
  const grantsAdministrator = grantable.some(
    (role) => chosen.has(role.id) && role.permissions.includes('administrator')
  )

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    onSavingChange(true)
    setError('')
    const body = {
      note,
      maxUses: uses === 'unlimited' ? null : Number(uses),
      expiresInHours: expiry === 'never' ? null : Number(expiry),
      roleIds,
    }
    try {
      const { invite } = await apiRequest<{ invite: CreatedInviteView }>(
        '/api/invites',
        { body, fallback: CREATE_FAILED }
      )
      onCreated(invite)
    } catch (error) {
      setError(error instanceof Error ? error.message : CREATE_FAILED)
    }
    onSavingChange(false)
  }

  return (
    <>
      <DialogHeader className="shrink-0">
        <DialogTitle>New invite</DialogTitle>
      </DialogHeader>
      <form onSubmit={submit} className="flex min-h-0 flex-1 flex-col">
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
              onChange={(event) => setNote(event.target.value)}
              maxLength={INVITE_NOTE_MAX}
              placeholder="Who is this for?"
              autoComplete="off"
            />
            <p className="text-pretty text-xs leading-5 text-muted-foreground">
              Visible only to you and invite managers.
            </p>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="invite-uses">Uses</Label>
              <Select value={uses} onValueChange={setUses}>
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
              <Select value={expiry} onValueChange={setExpiry}>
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
              <legend className="text-sm font-semibold">
                Roles for new accounts
              </legend>
              <p className="text-pretty text-xs leading-5 text-muted-foreground">
                Every account gets the Everyone role. Add only the roles they
                need.
              </p>
              {roles.isPending && (
                <p className="text-sm text-muted-foreground">Loading roles…</p>
              )}
              <FormError error={roles.error?.message} />
              {roles.isSuccess && grantable.length === 0 && (
                <p className="text-sm text-muted-foreground">
                  You can’t grant additional roles.
                </p>
              )}
              <RolePicker
                roles={grantable}
                selected={roleIds}
                onChange={setRoleIds}
              />
              {grantsAdministrator && (
                <Alert variant="destructive">
                  <TriangleAlert />
                  <AlertDescription>
                    Anyone who uses this link becomes a full administrator.
                    Choose one use and a short expiry.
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
          <AlertCircle />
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
