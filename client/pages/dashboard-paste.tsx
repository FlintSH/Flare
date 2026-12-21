import { PageHeader, pagePanelClassName } from '@/components/layout/page-header'
import { PasteForm } from '@/components/paste/paste-form'

import type { PastePageData } from '../bootstrap'

export default function DashboardPastePage({ data }: { data: PastePageData }) {
  return (
    <section aria-labelledby="paste-heading" className={pagePanelClassName}>
      <PageHeader
        className="mb-5 border-0 pb-0"
        actionsBesideTitle
        title={<span id="paste-heading">Paste</span>}
      />
      <PasteForm saved={data.saved} owner={data.owner} />
    </section>
  )
}
