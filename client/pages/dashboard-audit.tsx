import { Suspense } from 'react'

import { AuditLog } from '@/components/audit/audit-log'

import type { AuditPageData } from '../bootstrap'

export default function DashboardAuditPage({
  data,
}: {
  data?: AuditPageData | null
}) {
  return (
    <Suspense>
      <AuditLog initialPerson={data?.initialPerson ?? null} />
    </Suspense>
  )
}
