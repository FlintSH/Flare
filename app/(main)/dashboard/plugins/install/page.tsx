import Link from 'next/link'

import { AddPluginPage } from '@/components/plugins/add-plugin-page'
import {
  ReviewPlugin,
  UnreadableDraft,
} from '@/components/plugins/review-plugin'
import { Alert, AlertDescription } from '@/components/ui/alert'

import { isExample } from '@/lib/plugins/examples'
import { reviewDraft, reviewExample } from '@/lib/plugins/install'
import { listPlugins } from '@/lib/plugins/service'
import { pluginsOn } from '@/lib/plugins/switch'

import { requireDashboardPage } from '../../page-access'

/**
 * Add plugin, and the review an install ends on. Opening it runs nothing:
 * a link is fetched only when the admin presses Review plugin, and a
 * draft shows the tests Flare ran when it was saved.
 */
export default async function InstallPluginPage({
  searchParams,
}: {
  searchParams: Promise<{
    example?: string | string[]
    draft?: string | string[]
  }>
}) {
  await requireDashboardPage('/dashboard/plugins')
  const { example, draft } = await searchParams
  if (typeof draft === 'string' && draft) return <DraftReview id={draft} />
  if (!isExample(example)) {
    const { examples } = await listPlugins()
    return <AddPluginPage examples={examples} off={!pluginsOn()} />
  }
  return (
    <ReviewPlugin
      review={await reviewExample(example)}
      request={{ example }}
      off={!pluginsOn()}
    />
  )
}

async function DraftReview({ id }: { id: string }) {
  const read = await reviewDraft(id).catch((error: unknown) => {
    if (error instanceof Error && 'status' in error && error.status === 404)
      return null
    throw error
  })
  if (read && !read.ok) return <UnreadableDraft id={id} />
  if (!read)
    return (
      <div className="mx-auto max-w-3xl">
        <Alert variant="info">
          <AlertDescription>
            This draft was installed, discarded or withdrawn.{' '}
            <Link
              href="/dashboard/plugins"
              className="font-medium underline underline-offset-4"
            >
              Plugins
            </Link>
          </AlertDescription>
        </Alert>
      </div>
    )
  return (
    <ReviewPlugin
      review={read.review}
      request={{ draft: id }}
      off={!pluginsOn()}
    />
  )
}
