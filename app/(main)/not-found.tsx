import Link from 'next/link'

import { ArrowRight } from 'lucide-react'

import { PublicState } from '@/components/auth/public-state'
import { Footer } from '@/components/layout/footer'
import { Button } from '@/components/ui/button'

import { getConfig } from '@/lib/config'
import { showsShareFooter } from '@/lib/customization/sharing'

export default async function NotFound() {
  const config = await getConfig()
  // Visitors land here from expired, private or mistyped share links, so the
  // page follows share pages.
  const showFooter = showsShareFooter(
    config.settings.customization.published,
    config.settings.general.credits.showFooter
  )
  return (
    <PublicState
      title="Page not found"
      description="This link may have changed, expired or be private. If someone shared it with you, ask them for a new one."
      footer={showFooter ? <Footer /> : undefined}
    >
      <Button asChild className="h-11 w-full">
        <Link href="/dashboard">
          Go to your files
          <ArrowRight aria-hidden="true" />
        </Link>
      </Button>
    </PublicState>
  )
}
