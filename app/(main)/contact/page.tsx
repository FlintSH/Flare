import { InstancePageView } from '@/components/instance-pages/page-view'

import { instancePageMetadata } from '@/lib/instance-pages/metadata'

export const dynamic = 'force-dynamic'

export const generateMetadata = () => instancePageMetadata('contact')

export default function Page() {
  return <InstancePageView page="contact" />
}
