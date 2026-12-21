import { SetupWizard } from '@/components/setup/setup-wizard'

import type { SetupPageData } from '../bootstrap'

export default function SetupPage({ data }: { data: SetupPageData }) {
  return (
    <SetupWizard
      documentationUrl={data.documentationUrl}
      resumeStep={data.resumeStep}
      initialEmailEnabled={data.initialEmailEnabled}
      initialEmailRecoveryEnabled={data.initialEmailRecoveryEnabled}
    />
  )
}
