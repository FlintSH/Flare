'use client'

/**
 * The review screen an install ends on: what the plugin can do, its
 * settings, its author's tests and its source, then Install.
 */
import { useState } from 'react'

import Link from 'next/link'
import { useRouter } from 'next/navigation'

import { ChevronDown, ChevronLeft, Info, Loader2 } from 'lucide-react'

import { pagePanelClassName } from '@/components/layout/page-header'
import { SaveBar } from '@/components/shared/save-bar'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'

import { RefusedRequest, apiRequest } from '@/lib/client/request'
import type { PluginDetail, PluginReview } from '@/lib/plugins/service'
import type { TestReport } from '@/lib/plugins/tests'
import { cn } from '@/lib/utils'

import { useToast } from '@/hooks/use-toast'

import { PluginIcon } from './plugin-icon'
import {
  AuthorTests,
  CodeBlock,
  PluginPowers,
  SettingsFields,
} from './plugin-parts'
import { type SettingRow, draftFor, valuesFor } from './settings-draft'

export function ReviewPlugin({
  review,
  off,
}: {
  review: PluginReview
  /** `FLARE_PLUGINS=off`: it can be installed, but not turned on. */
  off: boolean
}) {
  const router = useRouter()
  const { toast } = useToast()
  const { manifest } = review
  const rows: SettingRow[] = Object.entries(manifest.settings).map(
    ([name, field]) => ({
      name,
      field,
      value: 'default' in field ? (field.default ?? null) : null,
    })
  )
  const [draft, setDraft] = useState(() => draftFor(rows))
  const [showSource, setShowSource] = useState(false)
  const [busy, setBusy] = useState<'on' | 'off' | null>(null)
  const [error, setError] = useState('')
  const [changed, setChanged] = useState(false)
  const lines = review.source.replace(/\n$/, '').split('\n').length

  async function install(enabled: boolean) {
    setBusy(enabled ? 'on' : 'off')
    setError('')
    try {
      const plugin = await apiRequest<PluginDetail>('/api/plugins', {
        body: {
          example: review.example,
          sourceHash: review.sourceHash,
          enabled,
          settings: valuesFor(rows, draft),
        },
        fallback: 'Could not install this plugin.',
      })
      toast({
        title: `${plugin.name} installed`,
        description: enabled
          ? manifest.hooks.includes('onUpload')
            ? 'It checks uploads from now on.'
            : 'It runs for new files from now on.'
          : 'Turn it on from its page when you’re ready.',
      })
      router.push(`/dashboard/plugins?plugin=${plugin.id}`)
    } catch (failure) {
      if (failure instanceof RefusedRequest && failure.status === 409)
        setChanged(failure.message.includes('changed since'))
      setError(
        failure instanceof Error
          ? failure.message
          : 'Could not install this plugin.'
      )
      setBusy(null)
    }
  }

  const runTests = () =>
    apiRequest<TestReport>('/api/plugins/try', {
      body: { example: review.example, settings: valuesFor(rows, draft) },
      fallback: 'Could not run the tests.',
    })

  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <Link
        href="/dashboard/plugins"
        className="-ml-1 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
      >
        <ChevronLeft className="h-4 w-4" aria-hidden="true" />
        Plugins
      </Link>
      <header className="flex items-start gap-4 pb-2">
        <PluginIcon name={manifest.icon} size="lg" />
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold tracking-tight">
            {manifest.name}
          </h1>
          {manifest.description && (
            <p className="mt-1.5 text-pretty text-sm text-muted-foreground sm:text-base">
              {manifest.description}
            </p>
          )}
          <p className="mt-2 text-xs text-muted-foreground">
            {manifest.version} · Comes with Flare
          </p>
        </div>
      </header>

      {review.installedId && (
        <Alert variant="info">
          <Info aria-hidden="true" />
          <AlertDescription>
            It’s already installed.{' '}
            <Link
              href={`/dashboard/plugins?plugin=${review.installedId}`}
              className="font-medium underline underline-offset-4"
            >
              Open it
            </Link>
          </AlertDescription>
        </Alert>
      )}

      <section className={pagePanelClassName} aria-labelledby="plugin-powers">
        <h2 id="plugin-powers" className="mb-4 text-base font-semibold">
          What it can do
        </h2>
        <PluginPowers runsFor={review.runsFor} powers={review.powers} />
      </section>

      {rows.length > 0 && (
        <section
          className={pagePanelClassName}
          aria-labelledby="plugin-settings"
        >
          <h2 id="plugin-settings" className="mb-5 text-base font-semibold">
            Settings
          </h2>
          <SettingsFields
            rows={rows}
            draft={draft}
            onChange={(name, value) =>
              setDraft((current) => ({ ...current, [name]: value }))
            }
            idPrefix="review"
          />
        </section>
      )}

      <AuthorTests cases={review.tests} run={runTests} off={off} />

      <section className={cn(pagePanelClassName, 'p-0 sm:p-0')}>
        <button
          type="button"
          aria-expanded={showSource}
          aria-controls="plugin-source"
          onClick={() => setShowSource((shown) => !shown)}
          className="flex w-full items-center justify-between gap-3 rounded-2xl px-4 py-4 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:px-6"
        >
          <span className="min-w-0">
            <span className="block text-base font-semibold">Source</span>
            <span className="mt-1 block break-all text-xs text-muted-foreground">
              {lines} lines · SHA-256 {review.sourceHash.slice(0, 8)}…
              {review.sourceHash.slice(-4)}
            </span>
          </span>
          <ChevronDown
            aria-hidden="true"
            className={cn(
              'h-4 w-4 shrink-0 text-muted-foreground transition-transform',
              showSource && 'rotate-180'
            )}
          />
        </button>
        {showSource && (
          <div id="plugin-source" className="border-t border-border/60">
            <CodeBlock code={review.source} />
          </div>
        )}
      </section>

      {!review.installedId && (
        <SaveBar
          sticky
          title={`Install ${manifest.name}`}
          description={
            error ? (
              <span role="alert" className="text-destructive">
                {error}
                {changed && (
                  <>
                    {' '}
                    <button
                      type="button"
                      onClick={() => router.refresh()}
                      className="font-medium underline underline-offset-4"
                    >
                      Review it again
                    </button>
                  </>
                )}
              </span>
            ) : off ? (
              'Plugins are off on this server, so it can only be installed off.'
            ) : undefined
          }
        >
          <Button
            variant="outline"
            onClick={() => install(false)}
            disabled={busy !== null}
          >
            {busy === 'off' && <Loader2 className="animate-spin" />}
            Install off
          </Button>
          <Button onClick={() => install(true)} disabled={busy !== null || off}>
            {busy === 'on' && <Loader2 className="animate-spin" />}
            Install and turn on
          </Button>
        </SaveBar>
      )}
    </div>
  )
}
