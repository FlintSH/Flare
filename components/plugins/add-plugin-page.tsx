'use client'

import { useEffect, useState } from 'react'

import Link from 'next/link'

import { ChevronLeft } from 'lucide-react'

import { pagePanelClassName } from '@/components/layout/page-header'

import type { ExampleSummary } from '@/lib/plugins/service'

import { AddPluginForm } from './add-plugin'
import { INSTALL_PAGE, clearHandoff, peekHandoff } from './handoff'
import { ReviewPlugin } from './review-plugin'

/** A README's deep link: `…/dashboard/plugins/install#from=<link>`. */
function linkFromAddress() {
  const hash = window.location.hash.slice(1)
  if (!hash) return null
  const from = new URLSearchParams(hash).get('from')
  // The link stays out of the address and the history from here on.
  const url = new URL(window.location.href)
  url.hash = ''
  window.history.replaceState(window.history.state, '', url)
  return from
}

/**
 * /dashboard/plugins/install without an example: the review the dialog
 * read, or the form, filled from a deep link when there is one.
 */
export function AddPluginPage({
  examples,
  off,
}: {
  examples: ExampleSummary[]
  off: boolean
}) {
  const [handed] = useState(() => peekHandoff(INSTALL_PAGE))
  const [review, setReview] = useState(
    handed?.kind === 'review' ? handed : null
  )
  const [link, setLink] = useState<string | null>(null)

  useEffect(() => {
    clearHandoff(INSTALL_PAGE)
  }, [])

  useEffect(() => {
    // Read once, after hydration: the server never sees the fragment.
    const from = linkFromAddress()
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the fragment is only in the browser, read once after hydration
    if (from) setLink(from)
  }, [])

  if (review)
    return (
      <ReviewPlugin
        key={review.review.sourceHash}
        review={review.review}
        request={review.request}
        off={off}
      />
    )

  return (
    <div className="mx-auto max-w-2xl space-y-5">
      <Link
        href="/dashboard/plugins"
        className="-ml-1 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
      >
        <ChevronLeft className="h-4 w-4" aria-hidden="true" />
        Plugins
      </Link>
      <h1 className="text-2xl font-semibold tracking-tight">Add plugin</h1>
      <section className={pagePanelClassName}>
        <AddPluginForm
          key={link ?? ''}
          examples={examples}
          link={link ?? ''}
          onRead={(read) =>
            setReview({
              kind: 'review',
              review: read.review.review,
              request: read.request,
            })
          }
        />
      </section>
    </div>
  )
}
