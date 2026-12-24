import { AuditLog } from '@/components/audit/audit-log'

import type { AuditPageData } from '../bootstrap'

export default function DashboardAuditPage({
  data,
}: {
  data?: AuditPageData | null
}) {
  return <AuditLog initialPerson={data?.initialPerson ?? null} />
}
