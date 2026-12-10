import { Suspense } from 'react'

import { filtersFromAddress } from '@/components/audit/audit-filters'
import { AuditLog } from '@/components/audit/audit-log'

import { hasPermission } from '@/lib/permissions/catalog'
import { findUserSummary } from '@/lib/users/admin'

import { requireDashboardPage } from '../page-access'

export default async function AuditPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const session = await requireDashboardPage('/dashboard/audit')
  const params = await searchParams
  // "View activity" on the Users page links here with the person's account.
  // The log names the people in its events; an account with none yet gets
  // its name here, for someone who may list accounts.
  const { actorId } = filtersFromAddress((name) => params[name])
  const person =
    actorId && hasPermission(session.user, 'users.read')
      ? await findUserSummary({ id: actorId }).catch(() => null)
      : null
  return (
    // The log reads the applied filters from the address.
    <Suspense>
      <AuditLog
        initialPerson={
          person?.name ? { id: person.id, name: person.name } : null
        }
      />
    </Suspense>
  )
}
