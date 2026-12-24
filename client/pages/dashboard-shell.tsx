import type { ReactNode } from 'react'

import { DashboardWrapper } from '@/components/dashboard/dashboard-wrapper'
import { ResumeAgentSignIn } from '@/components/integrations/resume-agent-sign-in'

import type { DashboardShellData } from '../bootstrap'

export default function DashboardShell(
  props: DashboardShellData & { children: ReactNode }
) {
  return (
    <>
      <ResumeAgentSignIn />
      <DashboardWrapper {...props} />
    </>
  )
}
