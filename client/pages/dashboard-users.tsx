import { Suspense } from 'react'

import { canSeeInvites } from '@/components/dashboard/navigation'
import { UsersWorkspace } from '@/components/invites/users-workspace'
import { PageHeader } from '@/components/layout/page-header'

import { useSession } from '@/lib/auth/client'

import type { UsersPageData } from '../bootstrap'

export default function DashboardUsersPage({
  data,
}: {
  data?: UsersPageData | null
}) {
  const { data: session } = useSession()
  const showInvites =
    data?.showInvites ?? (session?.user ? canSeeInvites(session.user) : false)

  return (
    <div className="container space-y-7">
      <PageHeader title="Users" />
      <Suspense>
        <UsersWorkspace showInvites={showInvites} />
      </Suspense>
    </div>
  )
}
