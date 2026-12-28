import { useRef, useState } from 'react'

import {
  Activity,
  Edit2,
  FolderOpen,
  LogOut,
  MoreVertical,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  UserX,
} from 'lucide-react'

import { activityHref } from '@/components/audit/audit-filters'
import { PageControls } from '@/components/dashboard/page-controls'
import { UserContentDialog } from '@/components/dashboard/user-content-dialog'
import { accountName } from '@/components/dashboard/user-list-utils'
import { UserEmailControls } from '@/components/email/user-email-controls'
import { initials } from '@/components/roles/people'
import { PermissionGate } from '@/components/roles/permission-gate'
import { RoleBadges } from '@/components/roles/role-badges'
import { RolePicker } from '@/components/roles/role-picker'
import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { FormError } from '@/components/shared/form-error'
import {
  formDialogBodyClassName,
  formDialogClassName,
  formDialogFooterClassName,
} from '@/components/shared/form-styles'
import { IntentLink } from '@/components/shared/intent-link'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'

import { useSession } from '@/lib/auth/client'
import { apiRequest } from '@/lib/client/request'
import { type Permission, resolvePermissions } from '@/lib/permissions/catalog'
import {
  canGrantRole,
  isEveryoneRole,
  userManagementRefusal,
} from '@/lib/permissions/policy'
import { useRouter } from '@/lib/router/navigation'
import { ACCOUNT_PASSWORD_MIN_LENGTH } from '@/lib/users/account-rules'
import {
  URL_ID_LENGTH,
  VANITY_ID_MAX_LENGTH,
  VANITY_ID_MIN_LENGTH,
  isUrlIdDraft,
  vanityIdDraft,
} from '@/lib/users/public-id-rules'
import { countOf, formatFileSize } from '@/lib/utils'
import { scrollFadeRef } from '@/lib/utils/scroll-fade'

import { toastError } from '@/hooks/toast-error'
import { useDebounced } from '@/hooks/use-debounced'
import { useNewIntent } from '@/hooks/use-new-intent'
import { usePermissions } from '@/hooks/use-permissions'
import { type ListedRole, useRoles } from '@/hooks/use-roles'
import { toast } from '@/hooks/use-toast'
import {
  type User,
  UserFormData,
  useUserManagement,
} from '@/hooks/use-user-management'

type Can = (permission: Permission) => boolean

/** Give long addresses a natural break without changing the copied text. */
function wrapEmail(email: string | null) {
  return email
    ?.split(/(?=@)/)
    .flatMap((part, index) => (index ? [<wbr key={index} />, part] : [part]))
}

function UserTableHeader() {
  return (
    <TableHeader className="sr-only bg-muted/30 sm:not-sr-only sm:table-header-group">
      <TableRow>
        <TableHead className="pl-3 sm:pl-4">User</TableHead>
        <TableHead className="hidden w-32 sm:table-cell lg:w-auto">
          Roles
        </TableHead>
        <TableHead className="hidden lg:table-cell">URL ID</TableHead>
        <TableHead className="hidden text-right lg:table-cell">Files</TableHead>
        <TableHead className="hidden whitespace-nowrap text-right lg:table-cell">
          Storage used
        </TableHead>
        <TableHead className="hidden text-right lg:table-cell">Links</TableHead>
        <TableHead className="w-[136px] pr-3 text-right sm:pr-4">
          Actions
        </TableHead>
      </TableRow>
    </TableHeader>
  )
}

function UserTableSkeleton() {
  return (
    <div
      className="overflow-hidden rounded-xl border bg-card"
      aria-label="Loading users"
      aria-busy="true"
      data-page-loading
    >
      <Table>
        <UserTableHeader />
        <TableBody>
          {Array.from({ length: 3 }, (_, index) => (
            <TableRow key={index}>
              <TableCell className="py-3 pl-4">
                <div className="flex items-center gap-3">
                  <Skeleton className="h-8 w-8 shrink-0 rounded-full" />
                  <div className="space-y-2">
                    <Skeleton className="h-3 w-24 sm:w-36" />
                    <Skeleton className="h-3 w-28 sm:w-44" />
                  </div>
                </div>
              </TableCell>
              <TableCell className="hidden sm:table-cell">
                <Skeleton className="h-4 w-14" />
              </TableCell>
              <TableCell className="hidden lg:table-cell">
                <Skeleton className="h-4 w-14" />
              </TableCell>
              <TableCell className="hidden lg:table-cell">
                <Skeleton className="ml-auto h-4 w-8" />
              </TableCell>
              <TableCell className="hidden lg:table-cell">
                <Skeleton className="ml-auto h-4 w-16" />
              </TableCell>
              <TableCell className="hidden lg:table-cell">
                <Skeleton className="ml-auto h-4 w-8" />
              </TableCell>
              <TableCell className="pr-4">
                <Skeleton className="ml-auto h-8 w-24" />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  )
}

export function UserList() {
  const { can, user: actor } = usePermissions()
  const roles = useRoles({ retry: false })
  const availableRoles = (roles.data?.roles ?? []).filter(
    (role) => !isEveryoneRole(role)
  )
  const roleLoadError = roles.error?.message ?? ''
  const canManageUser = (target: User) =>
    !userManagementRefusal(actor, {
      ...target,
      permissions: resolvePermissions(target.roles),
    })
  const [search, setSearch] = useState('')
  const settled = useDebounced(search, 250)
  // Clearing the field needn't wait.
  const query = search && settled
  const [role, setRole] = useState('ALL')
  const management = useUserManagement({
    search: query,
    roleId: role === 'ALL' ? '' : role,
  })
  const { isLoading, pagination } = management

  const [isDialogOpen, setIsDialogOpen] = useState(false)
  const [editingUser, setEditingUser] = useState<User | null>(null)
  const [viewingUser, setViewingUser] = useState<User | null>(null)
  const [isContentOpen, setIsContentOpen] = useState(false)
  const rowMenuTrigger = useRef<HTMLButtonElement | null>(null)
  const restoreRowMenuFocus = (event: Event) => {
    event.preventDefault()
    const target = rowMenuTrigger.current?.isConnected
      ? rowMenuTrigger.current
      : (document.querySelector<HTMLElement>(
          'button[aria-label^="More actions for"]'
        ) ?? document.getElementById('main-content'))
    target?.focus()
  }
  const [isDeleteDialogOpen, setIsDeleteDialogOpen] = useState(false)
  const [userToDelete, setUserToDelete] = useState<User | null>(null)
  const [userToSignOut, setUserToSignOut] = useState<User | null>(null)

  const startNewUser = () => {
    setEditingUser(null)
    setIsDialogOpen(true)
  }
  // Search and links elsewhere start an account with `?new=user`.
  useNewIntent('user', startNewUser, can('users.create'))

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative min-w-0 basis-full sm:max-w-sm sm:flex-1 sm:basis-auto">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            type="search"
            aria-label="Search users"
            placeholder="Search by name or email…"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            className="pl-9"
          />
        </div>
        <Select value={role} onValueChange={setRole}>
          <SelectTrigger
            aria-label="Filter users by role"
            className="w-40 max-sm:min-w-0 max-sm:flex-1"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="ALL">All roles</SelectItem>
            {availableRoles.map((role) => (
              <SelectItem key={role.id} value={role.id}>
                {role.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <PermissionGate permission="users.create">
          <Button onClick={startNewUser} className="ml-auto">
            <Plus className="h-4 w-4" />
            New user
          </Button>
        </PermissionGate>
      </div>
      <div className="flex min-h-8 items-center justify-between gap-3 text-sm text-muted-foreground">
        <p role="status">
          {usersStatus(management, Boolean(query || role !== 'ALL'))}
        </p>
        {(search || role !== 'ALL') && (
          <Button
            variant="ghost"
            size="sm"
            className="[@media(pointer:coarse)]:-my-1.5"
            onClick={() => {
              setSearch('')
              setRole('ALL')
            }}
          >
            Clear filters
          </Button>
        )}
      </div>
      <UsersResults
        management={management}
        renderRow={(user) => (
          <UserRow
            key={user.id}
            user={user}
            can={can}
            canManage={canManageUser(user)}
            onMenuTrigger={(trigger) => {
              rowMenuTrigger.current = trigger
            }}
            onEdit={() => {
              setEditingUser(user)
              setIsDialogOpen(true)
            }}
            onViewFiles={() => {
              setViewingUser(user)
              setIsContentOpen(true)
            }}
            onSignOut={() => setUserToSignOut(user)}
            onRemoveAvatar={() =>
              void management.removeUserAvatar(user.id).catch(reported)
            }
            onDelete={() => {
              setUserToDelete(user)
              setIsDeleteDialogOpen(true)
            }}
          />
        )}
      />

      <Dialog open={isDialogOpen} onOpenChange={setIsDialogOpen}>
        {/* The form can be taller than a phone screen, so the fields scroll
            between the title and the actions, which stay in view below a
            hairline. The scrolling edge fades while there is more. */}
        <DialogContent className={formDialogClassName}>
          <DialogHeader className="shrink-0">
            <DialogTitle>{editingUser ? 'Edit user' : 'New user'}</DialogTitle>
            <DialogDescription
              className={editingUser ? '[overflow-wrap:anywhere]' : 'sr-only'}
            >
              {editingUser
                ? wrapEmail(editingUser.email)
                : 'Create a new user account.'}
            </DialogDescription>
          </DialogHeader>
          {/* Mounted with each opening, so it starts from the user chosen. */}
          <UserForm
            editingUser={editingUser}
            management={management}
            availableRoles={availableRoles}
            roleLoadError={roleLoadError}
            onDone={() => setIsDialogOpen(false)}
          />
        </DialogContent>
      </Dialog>

      <UserContentDialog
        user={viewingUser}
        open={isContentOpen}
        can={can}
        onClose={() => setIsContentOpen(false)}
        onCloseAutoFocus={restoreRowMenuFocus}
      />

      <ConfirmDialog
        open={isDeleteDialogOpen}
        onOpenChange={setIsDeleteDialogOpen}
        title="Delete this user?"
        description={
          <>
            <span className="font-medium text-foreground">
              {userToDelete && accountName(userToDelete)}
            </span>{' '}
            and all their files and data will be permanently deleted.
          </>
        }
        confirmLabel="Delete user"
        destructive
        onConfirm={() => {
          if (userToDelete)
            void management.deleteUser(userToDelete.id).catch(reported)
        }}
        onCloseAutoFocus={restoreRowMenuFocus}
      />

      <SignOutDialog
        user={userToSignOut}
        onDone={() => setUserToSignOut(null)}
        onCloseAutoFocus={restoreRowMenuFocus}
      />
      {pagination && pagination.pageCount > 1 && (
        <PageControls
          page={pagination.page}
          pages={pagination.pageCount}
          noun="users"
          busy={isLoading}
          onPage={management.showPage}
        />
      )}
    </div>
  )
}

type Management = ReturnType<typeof useUserManagement>

/** A failed change has already said so in a toast. */
const reported = () => {}

/** What the line above the table says. */
function usersStatus(
  { loadError, isLoading, pagination, users }: Management,
  filtered: boolean
) {
  if (loadError) return 'Users unavailable'
  if (isLoading) return 'Loading users…'
  const total = pagination?.total ?? users.length
  return `${total} ${total === 1 ? 'user' : 'users'}${filtered ? ' found' : ''}`
}

/** The users table, or what stands in for it while there's none to show. */
function UsersResults({
  management: { loadError, isLoading, users, retry },
  renderRow,
}: {
  management: Management
  renderRow: (user: User) => React.ReactNode
}) {
  if (loadError)
    return (
      <div
        role="alert"
        className="rounded-xl border bg-card px-4 py-8 text-center"
      >
        <p className="font-semibold">Couldn’t load users</p>
        <Button variant="outline" size="sm" className="mt-3" onClick={retry}>
          <RefreshCw className="h-4 w-4" />
          Try again
        </Button>
      </div>
    )
  if (isLoading && users.length === 0) return <UserTableSkeleton />
  if (users.length === 0)
    return (
      <div className="rounded-xl border bg-card px-4 py-8 text-center">
        <p className="font-semibold">No users found</p>
        <p className="mt-1 text-sm text-muted-foreground">
          Try a different name, email or role.
        </p>
      </div>
    )
  return (
    <div
      className="overflow-hidden rounded-xl border bg-card"
      aria-busy={isLoading}
    >
      <Table className="table-fixed lg:table-auto" aria-label="Users">
        {/* The screen-reader-only header cannot size mobile columns. */}
        <colgroup className="sm:hidden">
          <col />
          <col className="w-[136px]" />
        </colgroup>
        <UserTableHeader />
        <TableBody>{users.map(renderRow)}</TableBody>
      </Table>
    </div>
  )
}

function UserIdentity({ user }: { user: User }) {
  return (
    <div className="flex items-center gap-3">
      <Avatar className="hidden h-8 w-8 shrink-0 sm:flex">
        <AvatarImage src={user.image || undefined} alt="" />
        <AvatarFallback>{initials(user.name)}</AvatarFallback>
      </Avatar>
      <div className="min-w-0 lg:max-w-[240px] xl:max-w-sm">
        <p className="truncate font-semibold" title={accountName(user)}>
          {accountName(user)}
        </p>
        <p
          className="truncate text-xs text-muted-foreground"
          title={user.email ?? undefined}
        >
          {user.email}
        </p>
        {user.invitedBy && (
          <p className="truncate text-xs text-muted-foreground">
            Invited by {user.invitedBy.name || 'an account'}
          </p>
        )}
        <div className="mt-1 space-y-1 text-xs text-muted-foreground lg:hidden">
          <p className="sm:hidden">
            <RoleBadges roles={user.roles} />
          </p>
          <p className="flex min-w-0 flex-wrap items-center gap-1 text-foreground">
            <code className="rounded bg-muted px-1.5 py-0.5">{user.urlId}</code>
            {user.vanityId && (
              <code
                className="max-w-full truncate rounded bg-primary/10 px-1.5 py-0.5"
                title={user.vanityId}
              >
                {user.vanityId}
              </code>
            )}
          </p>
          {/* Each separator wraps with the item after it,
                so no line ends in one. */}
          <p className="tabular-nums">
            {countOf(user._count.files, 'file')}{' '}
            <span className="whitespace-nowrap">
              · {formatFileSize(user.storageUsed)}
            </span>{' '}
            <span className="whitespace-nowrap">
              · {countOf(user._count.shortenedUrls, 'link')}
            </span>
          </p>
        </div>
      </div>
    </div>
  )
}

function UserRow({
  onEdit,
  ...menu
}: {
  user: User
  can: Can
  canManage: boolean
  /** Remembers the menu's button, for focus to return to. */
  onMenuTrigger: (trigger: HTMLButtonElement) => void
  onEdit: () => void
  onViewFiles: () => void
  onSignOut: () => void
  onRemoveAvatar: () => void
  onDelete: () => void
}) {
  const { user, can, canManage } = menu
  return (
    <TableRow>
      <TableCell className="py-3 pl-3 sm:pl-4">
        <UserIdentity user={user} />
      </TableCell>
      <TableCell className="hidden sm:table-cell">
        <RoleBadges roles={user.roles} />
      </TableCell>
      <TableCell className="hidden lg:table-cell">
        <div className="flex flex-col items-start gap-1">
          <code className="rounded bg-muted px-1.5 py-0.5 text-xs">
            {user.urlId}
          </code>
          {user.vanityId && (
            <code
              className="max-w-40 truncate rounded bg-primary/10 px-1.5 py-0.5 text-xs"
              title={user.vanityId}
            >
              {user.vanityId}
            </code>
          )}
        </div>
      </TableCell>
      <TableCell className="hidden text-right tabular-nums lg:table-cell">
        {user._count.files.toLocaleString('en-US')}
      </TableCell>
      <TableCell className="hidden whitespace-nowrap text-right tabular-nums lg:table-cell">
        {formatFileSize(user.storageUsed)}
      </TableCell>
      <TableCell className="hidden text-right tabular-nums lg:table-cell">
        {user._count.shortenedUrls.toLocaleString('en-US')}
      </TableCell>
      <TableCell className="pr-3 sm:pr-4">
        <div className="flex items-center justify-end gap-1.5">
          <Button
            variant="outline"
            size="sm"
            className="h-9 shrink-0 gap-1.5 px-2.5"
            disabled={
              !canManage ||
              (!can('users.update') &&
                !can('users.roles') &&
                !can('users.email'))
            }
            onClick={onEdit}
            aria-label={`Edit ${accountName(user)}`}
            title="Edit user"
          >
            <Edit2 className="h-3.5 w-3.5" />
            Edit
          </Button>
          <UserRowMenu {...menu} />
        </div>
      </TableCell>
    </TableRow>
  )
}

function UserRowMenu({
  user,
  can,
  canManage,
  onMenuTrigger,
  onViewFiles,
  onSignOut,
  onRemoveAvatar,
  onDelete,
}: Omit<Parameters<typeof UserRow>[0], 'onEdit'>) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="h-9 w-9 shrink-0 data-[state=open]:bg-accent"
          onFocus={(event) => onMenuTrigger(event.currentTarget)}
          onPointerDownCapture={(event) => onMenuTrigger(event.currentTarget)}
          aria-label={`More actions for ${accountName(user)}`}
          title="More actions"
        >
          <MoreVertical className="h-4 w-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="w-56"
        aria-label={`Actions for ${accountName(user)}`}
      >
        <DropdownMenuLabel className="truncate" title={accountName(user)}>
          {accountName(user)}
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          disabled={!can('content.read')}
          onSelect={onViewFiles}
          aria-label={`View content for ${accountName(user)}`}
        >
          <FolderOpen />
          View content
        </DropdownMenuItem>
        {can('audit.read') && (
          <DropdownMenuItem asChild>
            <IntentLink
              href={activityHref(user.id)}
              aria-label={`View activity for ${accountName(user)}`}
            >
              <Activity />
              View activity
            </IntentLink>
          </DropdownMenuItem>
        )}
        {can('users.sessions') && (
          <DropdownMenuItem
            disabled={!canManage}
            onSelect={onSignOut}
            aria-label={`Revoke sessions for ${accountName(user)}`}
          >
            <LogOut />
            Revoke sessions
          </DropdownMenuItem>
        )}
        {user.image && (
          <DropdownMenuItem
            disabled={!can('users.update') || !canManage}
            onSelect={onRemoveAvatar}
            aria-label={`Remove avatar for ${accountName(user)}`}
          >
            <UserX />
            Remove avatar
          </DropdownMenuItem>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem
          className="text-destructive focus:bg-danger/10 focus:text-destructive"
          onSelect={onDelete}
          disabled={!can('users.delete') || !canManage}
          aria-label={`Delete ${accountName(user)}`}
        >
          <Trash2 />
          Delete user
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** Where the form starts: the user being edited, or a blank new account. */
function initialForm(user: User | null): UserFormData {
  if (!user)
    return {
      name: '',
      email: '',
      password: '',
      roleIds: [],
    }
  return {
    name: user.name ?? '',
    email: user.email ?? '',
    roleIds: user.roles
      .filter((role) => !isEveryoneRole(role))
      .map((role) => role.id),
    urlId: user.urlId,
    vanityId: user.vanityId || '',
  }
}

function UserForm({
  editingUser,
  management: { isLoading, createUser, updateUser },
  availableRoles,
  roleLoadError,
  onDone,
}: {
  editingUser: User | null
  management: Management
  availableRoles: ListedRole[]
  roleLoadError: string
  onDone: () => void
}) {
  const router = useRouter()
  const { update: refreshSession } = useSession()
  const { can, user: actor } = usePermissions()
  const [formData, setFormData] = useState<UserFormData>(() =>
    initialForm(editingUser)
  )
  const edit = (change: Partial<UserFormData>) =>
    setFormData({ ...formData, ...change })
  const locked = !!editingUser && !can('users.update')

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const { roleIds, ...identity } = formData
    try {
      const changes = {
        ...(!editingUser || can('users.update') ? identity : {}),
        ...(can('users.roles') ? { roleIds } : {}),
      }
      if (editingUser) {
        await updateUser(editingUser.id, changes)
        if (editingUser.id === actor?.id) {
          await refreshSession()
          router.refresh()
        }
      } else {
        await createUser(changes)
      }
      onDone()
    } catch {
      // The form stays open on what was typed; the change said why it failed.
    }
  }

  return (
    <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
      <div ref={scrollFadeRef} className={formDialogBodyClassName}>
        <div className="grid grid-cols-1 gap-4">
          <UserField
            label="Username"
            id="name"
            disabled={locked}
            value={formData.name}
            onChange={(e) => edit({ name: e.target.value })}
            placeholder="Their name or handle"
            required
          />
          <UserField
            label="Email"
            id="email"
            disabled={locked}
            type="email"
            value={formData.email}
            onChange={(e) => edit({ email: e.target.value })}
            placeholder="name@example.com"
            required
          />
          <UserField
            id={editingUser ? 'newPassword' : 'password'}
            label={editingUser ? 'New password' : 'Password'}
            type="password"
            disabled={locked}
            value={formData.password}
            onChange={(e) => edit({ password: e.target.value })}
            placeholder={`At least ${ACCOUNT_PASSWORD_MIN_LENGTH} characters`}
            autoComplete="new-password"
            optional={Boolean(editingUser)}
            required={!editingUser}
            help={editingUser && 'Leave blank to keep the current password.'}
          />
          <fieldset
            disabled={!can('users.roles')}
            className="min-w-0 space-y-2"
          >
            <legend className="text-sm font-medium">Roles</legend>
            <p className="text-xs text-muted-foreground">
              Everyone applies to all accounts. Other roles add permissions.
            </p>
            <FormError error={roleLoadError} />
            <RolePicker
              roles={availableRoles}
              selected={formData.roleIds ?? []}
              onChange={(roleIds) => edit({ roleIds })}
              isDisabled={(role) => !canGrantRole(actor, role)}
            />
            {!can('users.roles') && (
              <p className="text-xs text-muted-foreground">
                You can’t assign roles.
              </p>
            )}
          </fieldset>
          {editingUser && (
            <>
              <UserField
                label="URL ID"
                id="urlId"
                spellCheck={false}
                disabled={locked}
                value={formData.urlId || ''}
                onChange={(e) => {
                  // File URLs use the ID as written, so case stays as typed.
                  if (isUrlIdDraft(e.target.value))
                    edit({ urlId: e.target.value })
                }}
                placeholder="e.g. ABC12"
                maxLength={URL_ID_LENGTH}
                help={`Exactly ${URL_ID_LENGTH} letters or numbers.`}
              />
              <UserField
                label="Vanity URL"
                id="vanityId"
                optional
                spellCheck={false}
                disabled={locked}
                value={formData.vanityId || ''}
                onChange={(e) =>
                  edit({ vanityId: vanityIdDraft(e.target.value) })
                }
                placeholder="e.g. my-custom-url"
                maxLength={VANITY_ID_MAX_LENGTH}
                help={`${VANITY_ID_MIN_LENGTH}–${VANITY_ID_MAX_LENGTH} letters or numbers. Hyphens are allowed between them.`}
              />
            </>
          )}
        </div>
        {editingUser && can('users.email') && (
          <UserEmailControls key={editingUser.id} userId={editingUser.id} />
        )}
      </div>
      <DialogFooter className={formDialogFooterClassName}>
        <Button type="button" variant="outline" onClick={onDone}>
          Cancel
        </Button>
        <Button
          type="submit"
          disabled={isLoading || (locked && !can('users.roles'))}
        >
          {isLoading ? 'Saving…' : editingUser ? 'Save changes' : 'Create user'}
        </Button>
      </DialogFooter>
    </form>
  )
}

/** A field in the new and edit forms. Only fields with a hint reference it. */
function UserField({
  id,
  label,
  optional,
  help,
  ...input
}: React.ComponentProps<typeof Input> & {
  id: string
  label: string
  optional?: boolean
  help?: string | null
}) {
  const hintId = help ? `${id}-help` : undefined
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>
        {label}
        {optional && (
          <>
            {' '}
            <span className="font-normal text-muted-foreground">
              (optional)
            </span>
          </>
        )}
      </Label>
      <Input id={id} aria-describedby={hintId} {...input} />
      {help && (
        <p id={hintId} className="text-xs text-muted-foreground">
          {help}
        </p>
      )}
    </div>
  )
}

/** Asks before signing an account out of every browser. */
function SignOutDialog({
  user,
  onDone,
  onCloseAutoFocus,
}: {
  user: User | null
  onDone: () => void
  onCloseAutoFocus: (event: Event) => void
}) {
  const [signingOut, setSigningOut] = useState(false)

  const revokeSessions = async () => {
    if (!user) return
    setSigningOut(true)
    try {
      await apiRequest(`/api/users/${user.id}/sessions`, {
        method: 'DELETE',
        fallback: 'Try again.',
      })
      toast({
        title: 'Sessions revoked',
        description: `${accountName(user)} will need to sign in again.`,
      })
      onDone()
    } catch (error) {
      toastError(
        'Couldn’t revoke sessions',
        error instanceof Error ? error.message : 'Try again.'
      )
    }
    setSigningOut(false)
  }

  return (
    <ConfirmDialog
      open={Boolean(user)}
      onOpenChange={onDone}
      title={`Sign out ${user ? accountName(user) : ''}?`}
      description="This ends all browser sessions. They can sign in again with the same credentials. API tokens still work."
      confirmLabel="Revoke sessions"
      busy={signingOut}
      onConfirm={() => void revokeSessions()}
      onCloseAutoFocus={onCloseAutoFocus}
    />
  )
}
