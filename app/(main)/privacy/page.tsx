import {
  InstancePageView,
  instancePageMetadata,
} from '@/components/instance-pages/page-view'

export const dynamic = 'force-dynamic'

export const generateMetadata = () => instancePageMetadata('privacy')

export default function Page() {
  return <InstancePageView page="privacy" />
}
