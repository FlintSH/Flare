'use client'

import { useEffect, useState } from 'react'

import Link from 'next/link'
import { useRouter } from 'next/navigation'

import { ChevronLeft, Loader2 } from 'lucide-react'

import { pagePanelClassName } from '@/components/layout/page-header'

import { apiRequest } from '@/lib/client/request'
import type { Inspected } from '@/lib/plugins/install'

import {
  type Handoff,
  clearHandoff,
  editPage,
  peekHandoff,
  pluginPage,
  updatePage,
} from './handoff'
import { problemWords } from './problem-words'
import { ReviewPlugin } from './review-plugin'

type Shown =
  | { kind: 'review'; handoff: Handoff & { kind: 'review' } }
  | { kind: 'reading' }
  | { kind: 'failed'; message: string; problems?: string[] }

/**
 * /dashboard/plugins/{id}/update: the review the editor or Check for update
 * handed over, or, when the page opens on its own, the plugin's latest
 * version read now. An editor's changes live only in the browser, so a
 * reload goes back to the editor.
 */
export function UpdatePluginPage({
  plugin,
  editor,
  off,
}: {
  plugin: { id: string; name: string }
  editor: boolean
  off: boolean
}) {
  const router = useRouter()
  const to = updatePage(plugin.id)
  const [shown, setShown] = useState<Shown>(() => {
    const handed = peekHandoff(to)
    return handed?.kind === 'review'
      ? { kind: 'review', handoff: handed }
      : { kind: 'reading' }
  })

  useEffect(() => {
    clearHandoff(to)
  }, [to])

  useEffect(() => {
    if (shown.kind !== 'reading') return
    if (editor) {
      // The editor's changes were handed over in this tab's memory, which
      // the server can't see; without them, go back to the editor.
      // react-doctor-disable-next-line react-doctor/nextjs-no-client-side-redirect -- only the browser knows the handoff is missing
      router.replace(editPage(plugin.id))
      return
    }
    const controller = new AbortController()
    apiRequest<Inspected>('/api/plugins/inspect', {
      body: { pluginId: plugin.id, latest: true },
      signal: controller.signal,
      fallback: 'Could not check for an update.',
    })
      .then((read) =>
        setShown(
          read.ok
            ? {
                kind: 'review',
                handoff: {
                  kind: 'review',
                  review: read.review,
                  request: { latest: true },
                },
              }
            : {
                kind: 'failed',
                message: 'The latest version has problems.',
                problems: read.problems.map(problemWords),
              }
        )
      )
      .catch((failure: unknown) => {
        if (controller.signal.aborted) return
        setShown({
          kind: 'failed',
          message:
            failure instanceof Error
              ? failure.message
              : 'Could not check for an update.',
        })
      })
    return () => controller.abort()
  }, [shown.kind, editor, plugin.id, router])

  if (shown.kind === 'review')
    return (
      <ReviewPlugin
        review={shown.handoff.review}
        request={shown.handoff.request}
        off={off}
      />
    )

  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <Link
        href={pluginPage(plugin.id)}
        className="-ml-1 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
      >
        <ChevronLeft className="h-4 w-4" aria-hidden="true" />
        Plugins
      </Link>
      <h1 className="text-2xl font-semibold tracking-tight">
        Update {plugin.name}
      </h1>
      <section className={pagePanelClassName} aria-live="polite">
        {shown.kind === 'reading' ? (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            {editor ? 'Opening the editor…' : 'Checking for an update…'}
          </p>
        ) : (
          <div role="alert" className="space-y-2 text-sm">
            <p className="font-medium text-destructive">{shown.message}</p>
            {shown.problems && (
              <ul className="list-disc space-y-1 pl-5 text-destructive">
                {shown.problems.slice(0, 8).map((problem) => (
                  <li key={problem}>{problem}</li>
                ))}
              </ul>
            )}
          </div>
        )}
      </section>
    </div>
  )
}
