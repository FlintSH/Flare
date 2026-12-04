'use client'

import Link from 'next/link'

import { RefreshCcw } from 'lucide-react'

import { PublicState } from '@/components/auth/public-state'
import { Button } from '@/components/ui/button'

// No footer: this boundary renders when loading the page failed, so it does
// not depend on instance settings that may be what failed.
export default function Error({
  retry,
}: {
  error: Error & { digest?: string }
  retry: () => void
}) {
  return (
    <PublicState
      title="Something went wrong"
      description="This page couldn’t be loaded."
    >
      <div className="flex flex-col gap-3">
        <Button className="h-11 w-full" onClick={() => retry()}>
          <RefreshCcw aria-hidden="true" />
          Try again
        </Button>
        <Button variant="outline" className="h-11 w-full" asChild>
          <Link href="/dashboard">Go to your files</Link>
        </Button>
      </div>
    </PublicState>
  )
}
