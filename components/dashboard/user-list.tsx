'use client'

import { useEffect, useRef, useState } from 'react'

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
import {
  useUserFiles,
  useUserUrls,
} from '@/components/dashboard/use-user-content'
import { UserContentDialog } from '@/components/dashboard/user-content-dialog'
import { accountName } from '@/components/dashboard/user-list-utils'
import { UserEmailControls } from '@/components/email/user-email-controls'
import { PermissionGate } from '@/components/roles/permission-gate'
import { RoleBadges } from '@/components/roles/role-badges'
import { RolePicker } from '@/components/roles/role-picker'
import {
  destructiveActionClassName,
  formDialogBodyClassName,
  formDialogClassName,
  formDialogFooterClassName,
} from '@/components/shared/form-styles'
import { IntentLink } from '@/components/shared/intent-link'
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

import { useNewIntent } from '@/hooks/use-new-intent'
import { usePermissions } from '@/hooks/use-permissions'
import { useRoles } from '@/hooks/use-roles'
import { useToast } from '@/hooks/use-toast'
import {
  type User,
  UserFormData,
  useUserManagement,
} from '@/hooks/use-user-management'

type Can = (permission: Permission) => boolean
type Role = NonNullable<ReturnType<typeof useRoles>['data']>['roles'][number]

function UserTableSkeleton() {
  return (
    <div
      className="overflow-hidden rounded-xl border bg-card"
      aria-label="Loading users"
      aria-busy="true"
    >
      <Table>
        <TableHeader className="sr-only bg-muted/30 sm:not-sr-only sm:table-header-group">
          <TableRow>
            <TableHead className="pl-4">User</TableHead>
            <TableHead className="hidden sm:table-cell">Roles</TableHead>
            <TableHead className="hidden lg:table-cell">URL ID</TableHead>
            <TableHead className="hidden text-right lg:table-cell">
              Files
            </TableHead>
            <TableHead className="hidden text-right lg:table-cell">
              Storage used
            </TableHead>
            <TableHead className="hidden text-right lg:table-cell">
              Links
            </TableHead>
            <TableHead className="pr-4 text-right">Actions</TableHead>
          </TableRow>
        </TableHeader>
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
  const availableRoles = roles.data?.roles ?? []
  const roleLoadError = roles.error?.message ?? ''
  const canManageUser = (target: User) =>
    !userManagementRefusal(actor, {
      ...target,
      permissions: resolvePermissions(target.roles),
    })
  const [search, setSearch] = useState('')
  const [query, setQuery] = useState('')
  const [role, setRole] = useState('ALL')
  useEffect(() => {
    const timer = setTimeout(() => setQuery(search), 250)
    return () => clearTimeout(timer)
  }, [search])
  const management = useUserManagement({ search: query, roleId: role })
  const { isLoading, currentPage, pagination, fetchUsers } = management

  const [isDialogOpen, setIsDialogOpen] = useState(false)
  const [editingUser, setEditingUser] = useState<User | null>(null)
  const [viewingUser, setViewingUser] = useState<User | null>(null)
  const files = useUserFiles(viewingUser)
  const urls = useUserUrls(viewingUser)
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

  useEffect(() => {
    fetchUsers()
  }, [fetchUsers])

  const startNewUser = () => {
    setEditingUser(null)
    setIsDialogOpen(true)
  }
  // Search and links elsewhere start an account with `?new=user`.
  useNewIntent('user', startNewUser, can('users.create'))

  const handleViewFiles = (user: User) => {
    files.reset()
    urls.reset()
    setViewingUser(user)
  }

  const handleRemoveAvatar = async (userId: string) => {
    try {
      await management.removeUserAvatar(userId)
    } catch (error) {
      console.error('Error removing avatar:', error)
    }
  }

  const handleDeleteUser = async (userId: string) => {
    try {
      await management.deleteUser(userId)
      // The confirmation closed when it was answered. One opened since, for
      // someone else, stays as it is.
      setUserToDelete((current) => (current?.id === userId ? null : current))
    } catch (error) {
      console.error('Error during user deletion process:', error)
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative min-w-0 basis-full sm:max-w-sm sm:flex-1 sm:basis-auto">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
            aria-hidden="true"
          />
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
          <SelectTrigger aria-label="Filter users by role" className="w-40">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="ALL">All roles</SelectItem>
            {availableRoles
              .filter((role) => !isEveryoneRole(role))
              .map((role) => (
                <SelectItem key={role.id} value={role.id}>
                  {role.name}
                </SelectItem>
              ))}
          </SelectContent>
        </Select>
        <PermissionGate permission="users.create">
          <Button onClick={startNewUser} className="ml-auto">
            <Plus className="h-4 w-4" aria-hidden="true" />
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
            onClick={() => {
              setSearch('')
              setQuery('')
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
            onViewFiles={() => handleViewFiles(user)}
            onSignOut={() => setUserToSignOut(user)}
            onRemoveAvatar={() => handleRemoveAvatar(user.id)}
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
            <DialogDescription className={editingUser ? undefined : 'sr-only'}>
              {editingUser ? editingUser.email : 'Create a new user account.'}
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
        files={files}
        urls={urls}
        can={can}
        onClose={() => {
          files.cancel()
          urls.cancel()
          setViewingUser(null)
        }}
        onCloseAutoFocus={restoreRowMenuFocus}
      />

      <AlertDialog
        open={isDeleteDialogOpen}
        onOpenChange={setIsDeleteDialogOpen}
      >
        <AlertDialogContent onCloseAutoFocus={restoreRowMenuFocus}>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this user?</AlertDialogTitle>
            <AlertDialogDescription className="break-words">
              <span className="font-medium text-foreground">
                {userToDelete && accountName(userToDelete)}
              </span>{' '}
              and all their files and data will be permanently deleted.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel
              onClick={() => {
                setUserToDelete(null)
                setIsDeleteDialogOpen(false)
              }}
            >
              Cancel
            </AlertDialogCancel>
            <AlertDialogAction
              className={destructiveActionClassName}
              onClick={() => {
                if (userToDelete) {
                  handleDeleteUser(userToDelete.id)
                }
              }}
            >
              Delete user
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <SignOutDialog
        user={userToSignOut}
        onDone={() => setUserToSignOut(null)}
        onCloseAutoFocus={restoreRowMenuFocus}
      />
      {pagination && pagination.pages > 1 && (
        <div className="flex justify-center">
          <PageControls
            page={currentPage}
            pages={pagination.pages}
            noun="users"
            busy={isLoading}
            onPage={(page) => fetchUsers(page)}
          />
        </div>
      )}
    </div>
  )
}

type Management = ReturnType<typeof useUserManagement>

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
  management: { loadError, isLoading, users, currentPage, fetchUsers },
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
        <Button
          variant="outline"
          size="sm"
          className="mt-3"
          onClick={() => fetchUsers(currentPage)}
        >
          <RefreshCw className="h-4 w-4" aria-hidden="true" />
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
        <TableHeader className="sr-only bg-muted/30 sm:not-sr-only sm:table-header-group">
          <TableRow>
            <TableHead className="pl-3 sm:pl-4">User</TableHead>
            <TableHead className="hidden w-32 sm:table-cell lg:w-auto">
              Roles
            </TableHead>
            <TableHead className="hidden lg:table-cell">URL ID</TableHead>
            <TableHead className="hidden text-right lg:table-cell">
              Files
            </TableHead>
            <TableHead className="hidden whitespace-nowrap text-right lg:table-cell">
              Storage used
            </TableHead>
            <TableHead className="hidden text-right lg:table-cell">
              Links
            </TableHead>
            <TableHead className="w-[136px] pr-3 text-right sm:pr-4">
              Actions
            </TableHead>
          </TableRow>
        </TableHeader>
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
        <AvatarFallback>
          {user.name
            ?.split(' ')
            .map((name) => name[0])
            .join('')
            .slice(0, 2)
            .toUpperCase()}
        </AvatarFallback>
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
  user,
  can,
  canManage,
  onMenuTrigger,
  onEdit,
  onViewFiles,
  onSignOut,
  onRemoveAvatar,
  onDelete,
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
            <Edit2 className="h-3.5 w-3.5" aria-hidden="true" />
            Edit
          </Button>
          <UserRowMenu
            user={user}
            can={can}
            canManage={canManage}
            onMenuTrigger={onMenuTrigger}
            onViewFiles={onViewFiles}
            onSignOut={onSignOut}
            onRemoveAvatar={onRemoveAvatar}
            onDelete={onDelete}
          />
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
          <MoreVertical className="h-4 w-4" aria-hidden="true" />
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
          <FolderOpen aria-hidden="true" />
          View content
        </DropdownMenuItem>
        {can('audit.read') && (
          <DropdownMenuItem asChild>
            <IntentLink
              href={activityHref(user.id)}
              aria-label={`View activity for ${accountName(user)}`}
            >
              <Activity aria-hidden="true" />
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
            <LogOut aria-hidden="true" />
            Revoke sessions
          </DropdownMenuItem>
        )}
        {user.image && (
          <DropdownMenuItem
            disabled={!can('users.update') || !canManage}
            onSelect={onRemoveAvatar}
            aria-label={`Remove avatar for ${accountName(user)}`}
          >
            <UserX aria-hidden="true" />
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
          <Trash2 aria-hidden="true" />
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
  availableRoles: Role[]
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
      if (editingUser) {
        await updateUser(editingUser.id, {
          ...(can('users.update') ? identity : {}),
          ...(can('users.roles') ? { roleIds } : {}),
        })
        if (editingUser.id === actor?.id) {
          await refreshSession()
          router.refresh()
        }
      } else {
        await createUser({
          ...identity,
          ...(can('users.roles') ? { roleIds } : {}),
        })
      }
      onDone()
    } catch (error) {
      console.error('Error saving user:', error)
    }
  }

  return (
    <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
      <div ref={scrollFadeRef} className={formDialogBodyClassName}>
        <div className="grid gap-4">
          <div className="space-y-2">
            <Label htmlFor="name">Username</Label>
            <Input
              id="name"
              disabled={locked}
              value={formData.name}
              onChange={(e) => edit({ name: e.target.value })}
              placeholder="Their name or handle"
              required
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="email">Email</Label>
            <Input
              id="email"
              disabled={locked}
              type="email"
              value={formData.email}
              onChange={(e) => edit({ email: e.target.value })}
              placeholder="name@example.com"
              required
            />
          </div>
          <PasswordField
            editing={Boolean(editingUser)}
            locked={locked}
            value={formData.password}
            onChange={(password) => edit({ password })}
          />
          <fieldset disabled={!can('users.roles')} className="space-y-2">
            <legend className="text-sm font-medium">Roles</legend>
            <p className="text-xs text-muted-foreground">
              Everyone applies to all accounts. Other roles add permissions.
            </p>
            {roleLoadError && (
              <p role="alert" className="text-sm text-destructive">
                {roleLoadError}
              </p>
            )}
            <RolePicker
              roles={availableRoles.filter((role) => !isEveryoneRole(role))}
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
            <PublicIdFields formData={formData} locked={locked} edit={edit} />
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
          disabled={
            isLoading ||
            (Boolean(editingUser) &&
              !can('users.update') &&
              !can('users.roles'))
          }
        >
          {isLoading ? 'Saving…' : editingUser ? 'Save changes' : 'Create user'}
        </Button>
      </DialogFooter>
    </form>
  )
}

/** A new account's password, or an optional new one for an account. */
function PasswordField({
  editing,
  locked,
  value,
  onChange,
}: {
  editing: boolean
  locked: boolean
  value: string | undefined
  onChange: (password: string) => void
}) {
  if (!editing)
    return (
      <div className="space-y-2">
        <Label htmlFor="password">Password</Label>
        <Input
          id="password"
          type="password"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={`At least ${ACCOUNT_PASSWORD_MIN_LENGTH} characters`}
          autoComplete="new-password"
          required
        />
      </div>
    )
  return (
    <div className="space-y-2">
      <Label htmlFor="newPassword">
        New password{' '}
        <span className="font-normal text-muted-foreground">(optional)</span>
      </Label>
      <Input
        id="newPassword"
        disabled={locked}
        type="password"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={`At least ${ACCOUNT_PASSWORD_MIN_LENGTH} characters`}
        autoComplete="new-password"
        aria-describedby="newPassword-help"
      />
      <p id="newPassword-help" className="text-xs text-muted-foreground">
        Leave blank to keep the current password.
      </p>
    </div>
  )
}

/** The account's URL ID and vanity URL, which only editing shows. */
function PublicIdFields({
  formData,
  locked,
  edit,
}: {
  formData: UserFormData
  locked: boolean
  edit: (change: Partial<UserFormData>) => void
}) {
  return (
    <>
      <div className="space-y-2">
        <Label htmlFor="urlId">URL ID</Label>
        <Input
          id="urlId"
          spellCheck={false}
          disabled={locked}
          value={formData.urlId || ''}
          onChange={(e) => {
            // File URLs use the ID as written, so case stays as typed.
            if (isUrlIdDraft(e.target.value)) edit({ urlId: e.target.value })
          }}
          placeholder="e.g. ABC12"
          maxLength={URL_ID_LENGTH}
          aria-describedby="urlId-help"
        />
        <p id="urlId-help" className="text-xs text-muted-foreground">
          Exactly {URL_ID_LENGTH} letters or numbers.
        </p>
      </div>
      <div className="space-y-2">
        <Label htmlFor="vanityId">
          Vanity URL{' '}
          <span className="font-normal text-muted-foreground">(optional)</span>
        </Label>
        <Input
          id="vanityId"
          spellCheck={false}
          disabled={locked}
          value={formData.vanityId || ''}
          onChange={(e) => edit({ vanityId: vanityIdDraft(e.target.value) })}
          placeholder="e.g. my-custom-url"
          maxLength={VANITY_ID_MAX_LENGTH}
          aria-describedby="vanityId-help"
        />
        <p id="vanityId-help" className="text-xs text-muted-foreground">
          {VANITY_ID_MIN_LENGTH}–{VANITY_ID_MAX_LENGTH} letters or numbers.
          Hyphens are allowed between them.
        </p>
      </div>
    </>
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
  const { toast } = useToast()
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
      toast({
        title: 'Couldn’t revoke sessions',
        description: error instanceof Error ? error.message : 'Try again.',
        variant: 'destructive',
      })
    }
    setSigningOut(false)
  }

  return (
    <AlertDialog
      open={Boolean(user)}
      onOpenChange={(open) => {
        if (!open && !signingOut) onDone()
      }}
    >
      <AlertDialogContent onCloseAutoFocus={onCloseAutoFocus}>
        <AlertDialogHeader>
          <AlertDialogTitle>
            Sign out {user && accountName(user)}?
          </AlertDialogTitle>
          <AlertDialogDescription>
            This ends all browser sessions. They can sign in again with the same
            credentials. API tokens still work.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={signingOut}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            disabled={signingOut}
            onClick={(event) => {
              event.preventDefault()
              void revokeSessions()
            }}
          >
            {signingOut ? 'Revoking…' : 'Revoke sessions'}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
