import Link from 'next/link'

import { Sparkles } from 'lucide-react'

import { Button } from '@/components/ui/button'

/** The profile's way into Flare Wrapped. */
export function WrappedEntry({ year }: { year: number }) {
  return (
    <Button variant="outline" asChild className="group gap-2">
      <Link href="/dashboard/profile/wrapped">
        <Sparkles
          className="h-4 w-4 text-orange-500 transition-transform group-hover:rotate-12 motion-reduce:transition-none dark:text-amber-400"
          aria-hidden="true"
        />
        Your {year} Wrapped
      </Link>
    </Button>
  )
}
