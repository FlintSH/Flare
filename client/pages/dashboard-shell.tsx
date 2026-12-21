import type { ReactNode } from 'react'

import { DashboardWrapper } from '@/components/dashboard/dashboard-wrapper'
import { ResumeAgentSignIn } from '@/components/integrations/resume-agent-sign-in'

import type { InstanceFeatures } from '@/lib/navigation/places'
import type { SavedUploadSettings } from '@/lib/uploads/saved-settings'

export interface DashboardShellProps {
  children: ReactNode
  showFooter: boolean
  maxUploadSize: number | null
  saved: SavedUploadSettings | null
  features: InstanceFeatures
}

export default function DashboardShell({
  children,
  showFooter,
  maxUploadSize,
  saved,
  features,
}: DashboardShellProps) {
  return (
    <>
      <ResumeAgentSignIn />
      <DashboardWrapper
        showFooter={showFooter}
        maxUploadSize={maxUploadSize}
        saved={saved}
        features={features}
      >
        {children}
      </DashboardWrapper>
    </>
  )
}
