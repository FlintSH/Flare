import { Suspense } from 'react'

import { canSeeInvites } from '@/components/dashboard/navigation'
import { UsersWorkspace } from '@/components/invites/users-workspace'
import { PageHeader } from '@/components/layout/page-header'

import { requireDashboardPage } from '../page-access'

export default async function UsersPage() {
  const session = await requireDashboardPage('/dashboard/users')
  const showInvites = canSeeInvites(session.user)

  return (
    <div className="container space-y-7">
      <PageHeader title="Users" />
      {/* The tab is read from the address (`?tab=invites`). */}
      <Suspense>
        <UsersWorkspace showInvites={showInvites} />
      </Suspense>
    </div>
  )
}
