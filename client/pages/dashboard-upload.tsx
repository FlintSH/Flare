import { Suspense } from 'react'

import { PageHeader, pagePanelClassName } from '@/components/layout/page-header'
import { UploadForm } from '@/components/upload/upload-form'

import type { UploadPageData } from '../bootstrap'

export default function DashboardUploadPage({
  data,
}: {
  data: UploadPageData
}) {
  return (
    <section aria-labelledby="upload-heading" className={pagePanelClassName}>
      <PageHeader
        className="mb-5 border-0 pb-0"
        actionsBesideTitle
        title={<span id="upload-heading">Upload</span>}
      />
      <Suspense>
        <UploadForm
          maxSize={data.maxSize}
          saved={data.saved}
          folder={data.folder}
          tips={data.tips ?? null}
        />
      </Suspense>
    </section>
  )
}
