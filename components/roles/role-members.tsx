import { useState } from 'react'

import { Loader2, Plus } from 'lucide-react'

import { pagePanelClassName } from '@/components/layout/page-header'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import { Button } from '@/components/ui/button'
import { cardTitleClassName } from '@/components/ui/card'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import { Skeleton } from '@/components/ui/skeleton'

import { useSession } from '@/lib/auth/client'
import { resolvePermissions } from '@/lib/permissions/catalog'
import { userManagementRefusal } from '@/lib/permissions/policy'
import { useRouter } from '@/lib/router/navigation'

import { toastError } from '@/hooks/toast-error'
import { useAccountQuery, useAccountRefresh } from '@/hooks/use-account-query'
import { usePermissions } from '@/hooks/use-permissions'
import type { ListedRole } from '@/hooks/use-roles'

import { PEOPLE_SEARCH, type Person, initials } from './people'
import { PersonSearch } from './person-search'
import { membershipRefusal, saveMembership } from './role-editor'

const PAGE_SIZE = 25

type MembersPage = {
  data?: Person[]
  pagination?: { total: number; pageCount: number; page: number }
}

/**
 * Who holds a role, with people added and removed in place. Each change is
 * saved at once through the account's own roles, so the same rules decide it
 * as on the Users page.
 */
export function RoleMembers({
  role,
  onChanged,
}: {
  /** The saved role, or undefined for one that isn't saved yet. */
  role: ListedRole | undefined
  /** Called after a person was added or removed. */
  onChanged: () => void
}) {
  return (
    <section className={pagePanelClassName} aria-labelledby="role-members">
      {role ? (
        <SavedRoleMembers key={role.id} role={role} onChanged={onChanged} />
      ) : (
        <>
          <h2 id="role-members" className={cardTitleClassName}>
            Members
          </h2>
          <p className="mt-2 text-sm text-muted-foreground">
            Create the role to add people.
          </p>
        </>
      )}
    </section>
  )
}

/**
 * Adds a person to the role or takes them out of it, one at a time, and
 * reads the lists that show it again.
 */
function useMembership(
  role: ListedRole,
  reload: () => Promise<unknown>,
  onChanged: () => void
) {
  const { user: actor } = usePermissions()
  const { update: refreshSession } = useSession()
  const router = useRouter()
  const refreshSearch = useAccountRefresh(PEOPLE_SEARCH)
  const [pendingId, setPendingId] = useState<string | null>(null)
  const [announcement, setAnnouncement] = useState('')

  const reloadLists = () => Promise.all([reload(), refreshSearch()])

  async function setMember(person: Person, member: boolean) {
    if (pendingId) return
    setPendingId(person.id)
    const failure = await saveMembership(person, role.id, member)
    if (failure === null) {
      setAnnouncement(
        `${person.name} ${member ? 'added to' : 'removed from'} ${role.name}.`
      )
      // The list, the search results and the role's count all show it. A
      // list that can't be read again says so itself.
      await reloadLists()
      onChanged()
      if (person.id === actor?.id) {
        // Their own permissions changed with it.
        await refreshSession()
        router.refresh()
      }
    } else {
      toastError(
        member
          ? `Couldn’t add ${person.name}`
          : `Couldn’t remove ${person.name}`,
        failure
      )
      // What the account holds now, to try again from.
      void reloadLists()
    }
    setPendingId(null)
  }

  return { pendingId, announcement, setMember }
}

function SavedRoleMembers({
  role,
  onChanged,
}: {
  role: ListedRole
  onChanged: () => void
}) {
  const { can, user: actor } = usePermissions()
  const [page, setPage] = useState(1)
  const [adding, setAdding] = useState(false)
  const canRead = can('users.read')
  const refusal = membershipRefusal(actor, role)
  const members = useAccountQuery<MembersPage>(
    'role-members',
    `/api/users?${new URLSearchParams({
      roleId: role.id,
      page: String(page),
      limit: String(PAGE_SIZE),
    })}`,
    {
      whole: true,
      enabled: canRead,
      fallback: 'Couldn’t load members.',
      placeholderData: (previous) => previous,
    }
  )
  const { pendingId, announcement, setMember } = useMembership(
    role,
    members.refetch,
    onChanged
  )
  const total = members.data?.pagination?.total ?? role.memberCount

  /** Why the actor can't change this person's roles, or null. */
  const personRefusal = (person: Person) =>
    userManagementRefusal(actor, {
      ...person,
      permissions: resolvePermissions(person.roles),
    })

  return (
    <>
      <div className="flex min-h-9 flex-wrap items-center justify-between gap-3">
        <h2 id="role-members" className={cardTitleClassName}>
          Members{' '}
          <span className="font-normal tabular-nums text-muted-foreground">
            {total.toLocaleString('en-US')}
          </span>
        </h2>
        {canRead && !refusal && (
          <Popover open={adding} onOpenChange={setAdding}>
            <PopoverTrigger asChild>
              <Button type="button" variant="outline" size="sm">
                <Plus />
                Add people
              </Button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-80 p-0">
              <PersonSearch
                label={`Add people to ${role.name}`}
                pendingId={pendingId}
                onPick={(person) => void setMember(person, true)}
                standing={(person) => ({
                  chosen: person.roles.some((held) => held.id === role.id),
                  refusal: personRefusal(person),
                })}
              />
            </PopoverContent>
          </Popover>
        )}
      </div>
      {canRead ? (
        <MemberList
          role={role}
          members={members}
          refusal={refusal}
          personRefusal={personRefusal}
          pendingId={pendingId}
          onRemove={(person) => void setMember(person, false)}
          onPage={setPage}
          page={page}
        />
      ) : (
        <p className="mt-2 text-sm text-muted-foreground">
          You need “View users” to see members.
        </p>
      )}
      <p className="sr-only" role="status">
        {announcement}
      </p>
    </>
  )
}

const memberListClassName =
  'mt-4 divide-y divide-border/60 rounded-xl border border-border/60'
// Leave room to distinguish similar accounts before choosing Remove.
const memberRowClassName =
  'flex min-h-14 items-center gap-3 px-3 py-1.5 max-sm:px-2 max-[375px]:gap-1.5 [@media(pointer:coarse)]:min-h-[3.75rem]'
const memberAvatarClassName = 'size-8 shrink-0 rounded-full max-[375px]:hidden'

/** Match the known rows while loading so the permission search stays put. */
function LoadingMembers({ count }: { count: number }) {
  const message = 'Loading members…'
  if (!count)
    return (
      <p role="status" className="mt-2 text-sm text-muted-foreground">
        {message}
      </p>
    )
  return (
    <div role="status" className={memberListClassName}>
      {Array.from({ length: count }, (_, index) => (
        <div key={index} className={memberRowClassName}>
          <Skeleton className={memberAvatarClassName} />
          {index === 0 ? (
            <span className="text-sm text-muted-foreground">{message}</span>
          ) : (
            <Skeleton className="h-4 w-28" />
          )}
        </div>
      ))}
    </div>
  )
}

function MemberList({
  role,
  members,
  refusal,
  personRefusal,
  pendingId,
  onRemove,
  page,
  onPage,
}: {
  role: ListedRole
  members: ReturnType<typeof useAccountQuery<MembersPage>>
  /** Why the actor can't change who holds this role, or null. */
  refusal: string | null
  personRefusal: (person: Person) => string | null
  pendingId: string | null
  onRemove: (person: Person) => void
  page: number
  onPage: (page: number) => void
}) {
  const { user: actor } = usePermissions()
  const people = members.data?.data ?? []
  const pages =
    members.data?.pagination?.pageCount ??
    (members.isPending ? Math.ceil(role.memberCount / PAGE_SIZE) : 1)
  const loading = members.isPending || members.isFetching
  // Removing the last person on the last page leaves one page fewer.
  const shownPage = Math.min(page, Math.max(pages, 1))
  return (
    <>
      {refusal && (
        <p className="mt-2 text-sm text-muted-foreground">{refusal}</p>
      )}
      {members.isPending && (
        <LoadingMembers
          count={Math.min(
            PAGE_SIZE,
            Math.max(0, role.memberCount - (page - 1) * PAGE_SIZE)
          )}
        />
      )}
      {members.isError && (
        <div
          role="alert"
          className="mt-3 flex flex-wrap items-center gap-3 text-sm text-destructive"
        >
          {members.error.message}
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void members.refetch()}
          >
            Try again
          </Button>
        </div>
      )}
      {members.isSuccess && people.length === 0 && (
        <p className="mt-2 text-sm text-muted-foreground">
          No one has this role yet.
        </p>
      )}
      {people.length > 0 && (
        <ul
          aria-label={`People with the ${role.name} role`}
          className={memberListClassName}
        >
          {people.map((person) => {
            const blocked = refusal ? null : personRefusal(person)
            return (
              <li key={person.id} className={memberRowClassName}>
                <Avatar className={`${memberAvatarClassName} text-xs`}>
                  <AvatarImage src={person.image || undefined} alt="" />
                  <AvatarFallback>{initials(person.name)}</AvatarFallback>
                </Avatar>
                <div className="min-w-0 flex-1">
                  <p
                    className="truncate text-sm font-semibold"
                    title={person.name ?? undefined}
                  >
                    {person.name}
                  </p>
                  <p
                    className="truncate text-xs text-muted-foreground"
                    title={blocked || person.email || undefined}
                  >
                    {blocked || person.email}
                  </p>
                </div>
                {/* Nobody takes a role from themselves here, where one
                    click could lock them out of this page. */}
                {!refusal && !blocked && person.id !== actor?.id && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="shrink-0 text-muted-foreground max-sm:px-1"
                    disabled={Boolean(pendingId)}
                    aria-label={`Remove ${person.name} from ${role.name}`}
                    onClick={() => onRemove(person)}
                  >
                    {pendingId === person.id && (
                      <Loader2 className="animate-spin" />
                    )}
                    Remove
                  </Button>
                )}
              </li>
            )
          })}
        </ul>
      )}
      {pages > 1 && (
        <nav
          aria-label="Member pages"
          className="mt-3 flex items-center justify-between gap-3 text-sm"
        >
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={shownPage <= 1 || loading}
            onClick={() => onPage(shownPage - 1)}
          >
            Previous
          </Button>
          <span className="tabular-nums text-muted-foreground">
            Page {shownPage} of {pages}
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={shownPage >= pages || loading}
            onClick={() => onPage(shownPage + 1)}
          >
            Next
          </Button>
        </nav>
      )}
    </>
  )
}
