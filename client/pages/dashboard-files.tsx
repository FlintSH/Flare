import { FileGrid } from '@/components/dashboard/file-grid'

import type { DashboardFilesPageData } from '../bootstrap'

export default function DashboardFilesPage({
  data,
}: {
  data?: DashboardFilesPageData | null
}) {
  return (
    <div className="min-w-0 space-y-6">
      <FileGrid initialLibrary={data?.initialLibrary} />
    </div>
  )
}
