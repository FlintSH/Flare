import { SetupWizard } from '@/components/setup/setup-wizard'

import type { SetupPageData } from '../bootstrap'

export default function SetupPage({ data }: { data: SetupPageData }) {
  return <SetupWizard {...data} />
}
