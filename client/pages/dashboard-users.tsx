import { canSeeInvites } from '@/components/dashboard/navigation'
import { UsersWorkspace } from '@/components/invites/users-workspace'
import { PageHeader } from '@/components/layout/page-header'

import { useSession } from '@/lib/auth/client'

export default function DashboardUsersPage() {
  const { data: session } = useSession()

  return (
    <div className="container space-y-7">
      <PageHeader title="Users" />
      <UsersWorkspace showInvites={canSeeInvites(session?.user)} />
    </div>
  )
}
