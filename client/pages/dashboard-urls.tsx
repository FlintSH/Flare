import { pagePanelClassName } from '@/components/layout/page-header'
import { LinksManager } from '@/components/links/links-manager'

export default function DashboardUrlsPage() {
  return (
    <section aria-labelledby="links-heading" className={pagePanelClassName}>
      <LinksManager />
    </section>
  )
}
