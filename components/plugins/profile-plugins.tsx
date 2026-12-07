'use client'

import { type ReactNode, useState } from 'react'

import { AlertTriangle, Loader2 } from 'lucide-react'

import { invalidate } from '@/components/file/actions/plugin-action-store'
import { SaveBar } from '@/components/shared/save-bar'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Switch } from '@/components/ui/switch'

import { apiRequest } from '@/lib/client/request'
import { FAILURE_STREAK } from '@/lib/plugins/limits'
import type { MyPlugins, OfferedPlugin } from '@/lib/plugins/mine'

import { useToast } from '@/hooks/use-toast'

import { MySuggestions } from './my-suggestions'
import { PluginIcon } from './plugin-icon'
import { SettingsFields } from './plugin-parts'
import { draftFor, valuesFor } from './settings-draft'

const message = (error: unknown, fallback: string) =>
  error instanceof Error ? error.message : fallback

/**
 * Profile › Plugins: the plugins an administrator lets people turn on for
 * their own files, each with its switch and their own settings, then the
 * plugins that run for everyone, then Suggest a plugin for those who may.
 */
export function ProfilePlugins({ initial }: { initial: MyPlugins }) {
  const [view, setView] = useState(initial)
  // Each row takes only its own plugin from an answer, so an earlier answer
  // for another row that arrives late can't undo that row's change.
  function apply(next: MyPlugins, id: string) {
    const fresh = next.offered.find((entry) => entry.id === id)
    setView((current) =>
      fresh
        ? {
            ...current,
            offered: current.offered.map((entry) =>
              entry.id === id ? fresh : entry
            ),
          }
        : next
    )
  }
  return (
    <div className="space-y-6">
      {view.offered.length > 0 && (
        <Card id="plugins-available" className="scroll-mt-28">
          <CardHeader>
            <CardTitle>Available to you</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            {view.offered.map((plugin) => (
              <OfferedPluginRow
                key={plugin.id}
                plugin={plugin}
                onChange={(next) => apply(next, plugin.id)}
              />
            ))}
          </CardContent>
        </Card>
      )}
      {view.everyone.length > 0 && (
        <Card id="plugins-everyone" className="scroll-mt-28">
          <CardHeader>
            <CardTitle>Running for everyone</CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="divide-y divide-border/60">
              {view.everyone.map((plugin) => (
                <li
                  key={plugin.id}
                  className="flex items-start gap-3 py-3 first:pt-0 last:pb-0"
                >
                  <PluginIcon name={plugin.icon} size="sm" />
                  <div className="min-w-0">
                    <p className="break-words text-sm font-medium">
                      {plugin.name}
                    </p>
                    <p className="text-pretty text-sm text-muted-foreground">
                      {plugin.summary}
                    </p>
                  </div>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}
      {view.suggestions && <MySuggestions initial={view.suggestions} />}
    </div>
  )
}

function OfferedPluginRow({
  plugin,
  onChange,
}: {
  plugin: OfferedPlugin
  onChange: (view: MyPlugins) => void
}) {
  const { toast } = useToast()
  const [busy, setBusy] = useState(false)
  // Turning it on waits here while required settings are filled in.
  const [turningOn, setTurningOn] = useState(false)
  const [draft, setDraft] = useState(() => draftFor(plugin.settings))
  const [error, setError] = useState('')
  const saved = draftFor(plugin.settings)
  const dirty = Object.keys(draft).some((name) => draft[name] !== saved[name])
  const idPrefix = `my-plugin-${plugin.id}`

  async function send(body: Record<string, unknown>) {
    setBusy(true)
    const view = await apiRequest<MyPlugins>(`/api/plugins/mine/${plugin.id}`, {
      method: 'PATCH',
      body,
      fallback: 'Could not change this plugin.',
    }).finally(() => setBusy(false))
    invalidate()
    onChange(view)
    // Saved or turned off: edits not sent are dropped. Otherwise they stay.
    const fresh = view.offered.find((entry) => entry.id === plugin.id)
    if (fresh && (body.settings || body.on === false))
      setDraft(draftFor(fresh.settings))
  }

  async function turn(on: boolean) {
    if (on && plugin.missingSettings.length) {
      setTurningOn(true)
      setError('')
      // The first setting it still needs.
      requestAnimationFrame(() =>
        document
          .getElementById(`${idPrefix}-${plugin.missingSettings[0]}`)
          ?.focus()
      )
      return
    }
    try {
      await send({ on })
    } catch (failure) {
      toast({
        variant: 'destructive',
        title: on ? 'Not turned on' : 'Not turned off',
        description: message(failure, 'Could not change this plugin.'),
      })
    }
  }

  async function save() {
    setError('')
    try {
      await send({
        settings: valuesFor(plugin.settings, draft),
        ...(turningOn && { on: true }),
      })
      if (turningOn) setTurningOn(false)
      else toast({ title: 'Settings saved' })
    } catch (failure) {
      setError(message(failure, 'Could not save these settings.'))
    }
  }

  async function resume(body: Record<string, unknown>) {
    try {
      // A new webhook typed in to fix it is saved with the resume, so the
      // held runs use it.
      await send({
        ...body,
        ...(dirty && { settings: valuesFor(plugin.settings, draft) }),
      })
    } catch (failure) {
      toast({
        variant: 'destructive',
        title: 'Not resumed',
        description: message(failure, 'Could not resume this plugin.'),
      })
    }
  }

  function cancel() {
    setDraft(saved)
    setError('')
    setTurningOn(false)
  }

  const shownOn = plugin.on || turningOn
  const showSettings = plugin.settings.length > 0 && shownOn

  return (
    <section
      className="rounded-xl border border-border/70 bg-muted/30 p-4"
      aria-labelledby={`${idPrefix}-name`}
    >
      <div className="flex items-start gap-3">
        <PluginIcon name={plugin.icon} className="hidden sm:flex" />
        <div className="min-w-0 flex-1">
          <div className="flex items-start justify-between gap-3">
            <h3
              id={`${idPrefix}-name`}
              className="min-w-0 break-words pt-0.5 text-sm font-semibold"
            >
              {plugin.name}
            </h3>
            <label className="flex shrink-0 items-center gap-2.5 text-sm text-muted-foreground">
              <span className="sr-only sm:not-sr-only">
                {shownOn ? 'On' : 'Off'}
              </span>
              <Switch
                checked={shownOn}
                onCheckedChange={(on) =>
                  turningOn && !on ? cancel() : void turn(on)
                }
                disabled={busy}
                aria-label={`${plugin.name} on`}
              />
            </label>
          </div>
          {plugin.description && (
            <p className="mt-1 text-pretty text-sm">{plugin.description}</p>
          )}
          <p className="mt-1 text-pretty text-sm text-muted-foreground">
            {plugin.summary}
          </p>
        </div>
      </div>

      {plugin.on && (
        <MyPluginNotices plugin={plugin} busy={busy} onResume={resume} />
      )}

      {showSettings && (
        <div className="mt-5 border-t border-border/60 pt-5">
          <SettingsFields
            rows={plugin.settings}
            draft={draft}
            onChange={(name, value) =>
              setDraft((current) => ({ ...current, [name]: value }))
            }
            idPrefix={idPrefix}
            disabled={busy}
          />
          {(dirty || error || turningOn) && (
            <SettingsBar
              plugin={plugin}
              turningOn={turningOn}
              error={error}
              busy={busy}
              onCancel={cancel}
              onSave={save}
            />
          )}
        </div>
      )}
    </section>
  )
}

/** The labels of the required settings `plugin` still needs. */
function missingLabels(plugin: OfferedPlugin) {
  return plugin.missingSettings
    .map(
      (name) =>
        plugin.settings.find((row) => row.name === name)?.field.label ?? name
    )
    .join(', ')
}

/** Save or undo a person's settings, or finish turning the plugin on. */
function SettingsBar({
  plugin,
  turningOn,
  error,
  busy,
  onCancel,
  onSave,
}: {
  plugin: OfferedPlugin
  turningOn: boolean
  error: string
  busy: boolean
  onCancel: () => void
  onSave: () => void
}) {
  let title = 'Unsaved changes'
  let description: ReactNode
  if (error) {
    title = 'Not saved'
    description = (
      <span role="alert" className="text-destructive">
        {error}
      </span>
    )
  } else if (turningOn) {
    title = 'Not on yet'
    description = `Fill in ${missingLabels(plugin)} to turn it on.`
  }
  return (
    <SaveBar
      className="mt-5 px-4 sm:px-5"
      tone={error ? undefined : 'unsaved'}
      title={title}
      description={description}
    >
      <Button variant="outline" onClick={onCancel} disabled={busy}>
        {turningOn ? 'Cancel' : 'Undo'}
      </Button>
      <Button onClick={onSave} disabled={busy}>
        {busy && <Loader2 className="animate-spin" />}
        {turningOn ? 'Turn on' : 'Save'}
      </Button>
    </SaveBar>
  )
}

/** A failing check, a pause, and its held runs, as they are for this person. */
function MyPluginNotices({
  plugin,
  busy,
  onResume,
}: {
  plugin: OfferedPlugin
  busy: boolean
  onResume: (body: Record<string, unknown>) => void
}) {
  return (
    <>
      {plugin.failing && (
        <Alert variant="warning" className="mt-4">
          <AlertTriangle aria-hidden="true" />
          <AlertDescription>
            Its last {FAILURE_STREAK} checks of your uploads failed. They’re
            still saved, without its changes, until it works again.
          </AlertDescription>
        </Alert>
      )}
      {plugin.pausedAt && (
        <Alert variant="warning" className="mt-4">
          <AlertTriangle aria-hidden="true" />
          <AlertDescription className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <span>
              Paused after its last {FAILURE_STREAK} runs on your files failed.{' '}
              {plugin.held > 0
                ? `${plugin.held.toLocaleString()} ${plugin.held === 1 ? 'run is' : 'runs are'} held until you resume it.`
                : 'New files are held until you resume it.'}
            </span>
            <span className="flex flex-wrap gap-2">
              {plugin.held > 0 && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => onResume({ resume: 'skip' })}
                  disabled={busy}
                >
                  Resume and skip {plugin.held === 1 ? 'it' : 'them'}
                </Button>
              )}
              <Button
                size="sm"
                variant={plugin.held > 0 ? 'default' : 'outline'}
                onClick={() => onResume({ resume: 'send' })}
                disabled={busy}
              >
                Resume
              </Button>
            </span>
          </AlertDescription>
        </Alert>
      )}
      {plugin.actionsPausedAt && (
        <Alert variant="warning" className="mt-4">
          <AlertTriangle aria-hidden="true" />
          <AlertDescription className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <span>
              Its actions failed {FAILURE_STREAK} times in a row, so they’re
              left out of your file menus until you resume them.
            </span>
            <Button
              size="sm"
              variant="outline"
              onClick={() => onResume({ resumeActions: true })}
              disabled={busy}
            >
              Resume
            </Button>
          </AlertDescription>
        </Alert>
      )}
    </>
  )
}
