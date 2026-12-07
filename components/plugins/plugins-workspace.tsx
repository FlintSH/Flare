'use client'

/**
 * Admin › Plugins: the installed plugins beside the selected one, in the
 * Roles page's layout. On phones the list and a plugin are screens of their
 * own; wider screens show the first plugin when none is picked.
 */
import { useEffect, useRef, useState } from 'react'

import Link from 'next/link'
import { useRouter } from 'next/navigation'

import { formatDistanceToNowStrict } from 'date-fns'
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Code2,
  Download,
  Info,
  Loader2,
  MoreHorizontal,
  Plus,
  RefreshCw,
  Trash2,
} from 'lucide-react'

import { invalidate } from '@/components/file/actions/plugin-action-store'
import { PageHeader, pagePanelClassName } from '@/components/layout/page-header'
import { SaveBar } from '@/components/shared/save-bar'
import { Alert, AlertDescription } from '@/components/ui/alert'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Label } from '@/components/ui/label'
import { NativeSelect } from '@/components/ui/native-select'
import { Switch } from '@/components/ui/switch'

import { apiRequest } from '@/lib/client/request'
import type { DraftSummary, PluginsView } from '@/lib/plugins/drafts'
import type { Inspected } from '@/lib/plugins/install'
import { FAILURE_STREAK } from '@/lib/plugins/limits'
import { originWords, updatable } from '@/lib/plugins/origin'
import { draftPage } from '@/lib/plugins/paths'
import type {
  ExampleSummary,
  PluginDetail,
  RunView,
} from '@/lib/plugins/service'
import { cn } from '@/lib/utils'

import { useToast } from '@/hooks/use-toast'

import { AddPluginDialog, ExampleLink } from './add-plugin'
import { AUDIENCE_WORDS } from './audience'
import { editPage, handOff, updatePage } from './handoff'
import { PluginIcon } from './plugin-icon'
import { PluginPowers, SettingsFields } from './plugin-parts'
import { problemWords } from './problem-words'
import { draftFor, valuesFor } from './settings-draft'

export interface RunPage {
  runs: RunView[]
  next: string | null
}

const message = (error: unknown, fallback: string) =>
  error instanceof Error ? error.message : fallback

const checksUploads = (plugin: PluginDetail) =>
  plugin.hooks.includes('onUpload')

/** What removing a plugin stops, and what goes with it. */
function removeWords(plugin: PluginDetail) {
  if (plugin.hooks.includes('onFileReady'))
    return 'It stops running, and its settings, activity, waiting runs and the data it keeps are deleted.'
  const stops = checksUploads(plugin)
    ? plugin.actions.length
      ? 'It stops checking uploads and leaves file menus'
      : 'It stops checking uploads'
    : 'It leaves file menus'
  return `${stops}, and its settings and activity are deleted.`
}

export function PluginsWorkspace({
  initial,
  picked: initialPick,
  runs: initialRuns,
}: {
  initial: PluginsView
  /** The plugin in the address, if any. */
  picked: string | null
  /** The first page of Activity for the plugin shown first, read with the page. */
  runs: (RunPage & { plugin: string }) | null
}) {
  const [list, setList] = useState(initial)
  const [picked, setPicked] = useState(initialPick)
  // Used once: a plugin picked later, or picked again, loads its own.
  const [firstRuns, setFirstRuns] = useState(initialRuns)
  const [adding, setAdding] = useState(false)
  const router = useRouter()
  const { plugins } = list
  const shown =
    plugins.find((plugin) => plugin.id === picked) ?? plugins[0] ?? null
  // Phones show the list until a plugin is picked.
  const explicit = Boolean(picked && shown?.id === picked)

  function pick(id: string | null) {
    setPicked(id)
    setFirstRuns(null)
    const url = new URL(window.location.href)
    if (id) url.searchParams.set('plugin', id)
    else url.searchParams.delete('plugin')
    window.history.replaceState(null, '', url)
    if (id) window.scrollTo({ top: 0 })
  }

  async function reload() {
    const fresh = await apiRequest<PluginsView>('/api/plugins', {
      fallback: 'Could not load plugins.',
    })
    setList(fresh)
    return fresh
  }

  function replace(plugin: PluginDetail) {
    const before = plugins.find((item) => item.id === plugin.id)
    // The dot on Admin comes from the layout, which only a refresh reads again.
    if (
      before &&
      (before.enabled !== plugin.enabled ||
        Boolean(before.pausedAt) !== Boolean(plugin.pausedAt) ||
        Boolean(before.actionsPausedAt) !== Boolean(plugin.actionsPausedAt))
    )
      router.refresh()
    setList((current) => ({
      ...current,
      plugins: current.plugins.map((item) =>
        item.id === plugin.id ? plugin : item
      ),
    }))
  }

  return (
    <div className="mx-auto flex max-w-7xl flex-col gap-7">
      <PageHeader
        title="Plugins"
        className={cn(explicit && 'hidden lg:flex')}
        actions={
          <Button onClick={() => setAdding(true)}>
            <Plus className="h-4 w-4" />
            Add plugin
          </Button>
        }
      />
      {list.off && (
        <Alert variant="warning">
          <AlertTriangle aria-hidden="true" />
          <AlertDescription>
            Plugins are off on this server. <code>FLARE_PLUGINS</code> is set to{' '}
            <code>off</code>, so none run and none can be turned on.
          </AlertDescription>
        </Alert>
      )}
      {plugins.length === 0 || !shown ? (
        <>
          {list.drafts.length > 0 && <WaitingForReview drafts={list.drafts} />}
          <NoPlugins examples={list.examples} />
        </>
      ) : (
        <div className="grid min-w-0 gap-6 lg:grid-cols-[300px_minmax(0,1fr)] lg:gap-9">
          <InstalledList
            plugins={plugins}
            drafts={list.drafts}
            shownId={shown.id}
            onPick={pick}
            className={cn(explicit && 'hidden lg:block')}
          />
          <div
            className={cn('min-w-0 space-y-5', !explicit && 'hidden lg:block')}
          >
            <button
              type="button"
              onClick={() => pick(null)}
              className="-ml-1 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground lg:hidden"
            >
              <ChevronLeft className="h-4 w-4" aria-hidden="true" />
              Plugins
            </button>
            <PluginPanel
              key={shown.id}
              plugin={shown}
              off={list.off}
              checks={plugins.filter(checksUploads)}
              runs={firstRuns?.plugin === shown.id ? firstRuns : null}
              onChange={replace}
              onReload={reload}
              onRemoved={async () => {
                pick(null)
                router.refresh()
                await reload()
              }}
            />
          </div>
        </div>
      )}
      <AddPluginDialog
        open={adding}
        onOpenChange={setAdding}
        examples={list.examples}
      />
    </div>
  )
}

function InstalledList({
  plugins,
  drafts,
  shownId,
  onPick,
  className,
}: {
  plugins: PluginDetail[]
  drafts: DraftSummary[]
  shownId: string
  onPick: (id: string) => void
  className?: string
}) {
  const checks = plugins.filter(checksUploads)
  const others = plugins.filter((plugin) => !checksUploads(plugin))
  // A plugin with only actions runs from file menus, not in the background.
  const background = others.filter((plugin) => plugin.hooks.length > 0)
  const menus = others.filter((plugin) => plugin.hooks.length === 0)
  const group = (id: string, heading: string, items: PluginDetail[]) =>
    items.length > 0 && (
      <section aria-labelledby={id} className="space-y-2">
        <h2 id={id} className="px-1 text-xs font-medium text-muted-foreground">
          {heading}
        </h2>
        <ol className="space-y-1">
          {items.map((plugin) => (
            <li key={plugin.id}>
              <PluginRow
                plugin={plugin}
                order={checksUploads(plugin) ? plugin.order : undefined}
                selected={plugin.id === shownId}
                onPick={onPick}
              />
            </li>
          ))}
        </ol>
      </section>
    )
  return (
    <aside className={cn('min-w-0 space-y-6', className)}>
      {drafts.length > 0 && <WaitingForReview drafts={drafts} />}
      {group('plugins-checks', 'Upload checks, in the order they run', checks)}
      {group('plugins-others', 'In the background', background)}
      {group('plugins-menus', 'In file menus', menus)}
    </aside>
  )
}

/** Drafts an agent or the editor saved, each opening its review. */
function WaitingForReview({ drafts }: { drafts: DraftSummary[] }) {
  return (
    <section aria-labelledby="plugins-drafts" className="space-y-2">
      <h2
        id="plugins-drafts"
        className="px-1 text-xs font-medium text-muted-foreground"
      >
        Waiting for review
      </h2>
      <ul className="space-y-1">
        {drafts.map((draft) => (
          <li key={draft.id}>
            <DraftRow draft={draft} />
          </li>
        ))}
      </ul>
    </section>
  )
}

function DraftRow({ draft }: { draft: DraftSummary }) {
  const failing =
    draft.tests && (draft.tests.failed || draft.tests.notRun)
      ? draft.tests
      : null
  return (
    <Link
      href={draftPage(draft.id)}
      className="flex w-full items-center gap-3 rounded-xl border border-dashed border-border px-3 py-2.5 text-left transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
    >
      <PluginIcon name={draft.icon} size="sm" />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium">
          {draft.plugin ? `${draft.name} ${draft.version}` : draft.name}
        </span>
        <span
          className={cn(
            'mt-0.5 block truncate text-xs',
            failing ? 'text-warning' : 'text-muted-foreground'
          )}
        >
          {failing
            ? draftTestWords(failing)
            : draft.suggested
              ? `Suggested by ${draft.by}`
              : draft.by}
        </span>
      </span>
      <ChevronRight
        className="h-4 w-4 shrink-0 text-muted-foreground"
        aria-hidden="true"
      />
    </Link>
  )
}

/** "1 of 3 tests failed", or how many the time limit left out. */
function draftTestWords({
  passed,
  failed,
  notRun,
}: NonNullable<DraftSummary['tests']>) {
  const total = passed + failed + notRun
  return failed
    ? `${failed} of ${total} tests failed`
    : `${notRun} of ${total} tests not run`
}

function PluginRow({
  plugin,
  order,
  selected,
  onPick,
}: {
  plugin: PluginDetail
  order?: number
  selected: boolean
  onPick: (id: string) => void
}) {
  return (
    <button
      type="button"
      onClick={() => onPick(plugin.id)}
      aria-current={selected ? 'true' : undefined}
      className={cn(
        'flex w-full items-center gap-3 rounded-xl border px-3 py-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background',
        selected
          ? 'lg:border-border lg:bg-card lg:shadow-sm'
          : 'border-transparent hover:bg-muted/40',
        selected && 'border-transparent'
      )}
    >
      {order !== undefined && (
        <span className="w-3 shrink-0 text-center text-xs tabular-nums text-muted-foreground">
          {order}
        </span>
      )}
      <PluginIcon name={plugin.icon} size="sm" />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium">
          {plugin.name}
        </span>
        <span
          className={cn(
            'mt-0.5 block truncate text-xs',
            plugin.problem ? 'text-warning' : 'text-muted-foreground'
          )}
        >
          {plugin.problem ??
            (plugin.update && 'Update available') ??
            (plugin.enabled
              ? plugin.audience === 'opt-in'
                ? peopleWords(plugin.people.on)
                : plugin.description
              : 'Off') ??
            plugin.version}
        </span>
      </span>
      <ChevronRight
        className="h-4 w-4 shrink-0 text-muted-foreground lg:hidden"
        aria-hidden="true"
      />
    </button>
  )
}

function PluginPanel({
  plugin,
  off,
  checks,
  runs,
  onChange,
  onReload,
  onRemoved,
}: {
  plugin: PluginDetail
  off: boolean
  checks: PluginDetail[]
  runs: RunPage | null
  onChange: (plugin: PluginDetail) => void
  onReload: () => Promise<unknown>
  onRemoved: () => Promise<void>
}) {
  const { toast } = useToast()
  const [switching, setSwitching] = useState(false)
  const [activity, setActivity] = useState(0)

  async function change(
    body: Record<string, unknown>,
    failed: string
  ): Promise<boolean> {
    setSwitching(true)
    try {
      onChange(
        await apiRequest<PluginDetail>(`/api/plugins/${plugin.id}`, {
          method: 'PATCH',
          body,
          fallback: 'Could not change this plugin.',
        })
      )
      // Turned on or off, or who it runs for: file menus ask again.
      invalidate()
      setSwitching(false)
      return true
    } catch (error) {
      toast({
        variant: 'destructive',
        title: failed,
        description: message(error, 'Could not change this plugin.'),
      })
      setSwitching(false)
      return false
    }
  }

  const turn = (enabled: boolean) =>
    change({ enabled }, enabled ? 'Not turned on' : 'Not turned off')

  async function release(held: 'send' | 'skip') {
    // Activity shows the runs as they are now.
    if (await change({ held }, held === 'send' ? 'Not sent' : 'Not skipped'))
      setActivity((count) => count + 1)
  }

  return (
    <>
      <section className={pagePanelClassName} aria-labelledby="plugin-name">
        <div className="flex items-start gap-4">
          <PluginIcon name={plugin.icon} size="lg" className="hidden sm:flex" />
          <div className="min-w-0 flex-1">
            <div className="flex items-start justify-between gap-3">
              <h2
                id="plugin-name"
                className="min-w-0 break-words text-lg font-semibold leading-tight"
              >
                {plugin.name}
              </h2>
              <div className="flex shrink-0 items-center gap-1">
                <label className="flex items-center gap-2.5 pr-1 text-sm text-muted-foreground">
                  <span className="sr-only sm:not-sr-only">
                    {plugin.enabled ? 'On' : 'Off'}
                  </span>
                  <Switch
                    checked={plugin.enabled}
                    onCheckedChange={turn}
                    disabled={switching || (off && !plugin.enabled)}
                    aria-label={`${plugin.name} on`}
                  />
                </label>
                <PluginMenu
                  plugin={plugin}
                  checks={checks}
                  onReload={onReload}
                  onRemoved={onRemoved}
                />
              </div>
            </div>
            {plugin.description && (
              <p className="mt-1.5 text-pretty text-sm text-muted-foreground">
                {plugin.description}
              </p>
            )}
            <p
              className="mt-3 text-xs text-muted-foreground"
              suppressHydrationWarning
            >
              {plugin.version} · {originWords(plugin.origin)} · Installed
              {plugin.installedBy && ` by ${plugin.installedBy}`} on{' '}
              {new Date(plugin.installedAt).toLocaleDateString(undefined, {
                day: 'numeric',
                month: 'short',
                year: 'numeric',
              })}
            </p>
          </div>
        </div>
        <RunsFor
          plugin={plugin}
          disabled={switching}
          onChange={async (audience) => {
            const changed = await change({ audience }, 'Not changed')
            // Its place in the run order moves with its group.
            if (changed)
              await onReload().catch(() =>
                toast({
                  title: 'Changed',
                  description: 'Reload the page to see the new order.',
                })
              )
            return changed
          }}
        />
        {plugin.update && (
          <Alert variant="info" className="mt-5">
            <Info aria-hidden="true" />
            <AlertDescription className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
              <span>Version {plugin.update} is available.</span>
              <Button size="sm" variant="outline" asChild>
                <Link href={updatePage(plugin.id)}>Review update</Link>
              </Button>
            </AlertDescription>
          </Alert>
        )}
        <PluginNotices
          plugin={plugin}
          busy={switching}
          off={off}
          onResume={(part) =>
            void change(
              part === 'actions' ? { resumeActions: true } : { resume: true },
              'Not resumed'
            )
          }
          onRelease={(held) => void release(held)}
        />
      </section>

      {plugin.settings.length > 0 && (
        <PluginSettings plugin={plugin} onChange={onChange} />
      )}

      <Activity
        key={activity}
        plugin={plugin}
        initial={activity ? null : runs}
      />

      <section className={pagePanelClassName} aria-labelledby="plugin-powers">
        <h2 id="plugin-powers" className="mb-4 text-base font-semibold">
          What it can do
        </h2>
        <PluginPowers runsFor={plugin.runsFor} powers={plugin.powers} />
      </section>
    </>
  )
}

/** "On for 3 people", or that nobody has turned it on yet. */
function peopleWords(on: number) {
  if (!on) return 'Nobody has turned it on yet'
  return `On for ${on.toLocaleString()} ${on === 1 ? 'person' : 'people'}`
}

/**
 * Who it runs for: every account, or only the people who turn it on in
 * their profile. Changing it asks first.
 */
function RunsFor({
  plugin,
  disabled,
  onChange,
}: {
  plugin: PluginDetail
  disabled: boolean
  onChange: (audience: PluginDetail['audience']) => Promise<boolean>
}) {
  const [asking, setAsking] = useState<PluginDetail['audience'] | null>(null)
  const [busy, setBusy] = useState(false)
  const id = `plugin-${plugin.id}-audience`
  const { on, troubled } = plugin.people

  async function confirm() {
    if (!asking) return
    setBusy(true)
    const changed = await onChange(asking).finally(() => setBusy(false))
    if (changed) setAsking(null)
  }

  return (
    <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-2">
      <Label htmlFor={id}>Runs for</Label>
      <NativeSelect
        id={id}
        value={plugin.audience}
        onChange={(event) => {
          const audience = event.target.value as PluginDetail['audience']
          if (audience !== plugin.audience) setAsking(audience)
        }}
        disabled={disabled}
        className="h-8 w-auto"
      >
        {Object.entries(AUDIENCE_WORDS).map(([value, words]) => (
          <option key={value} value={value}>
            {words}
          </option>
        ))}
      </NativeSelect>
      {plugin.audience === 'opt-in' && (
        <span className="text-sm text-muted-foreground">
          {peopleWords(on)}
          {troubled > 0 && (
            <span className="text-warning">
              {' '}
              · Paused or failing for {troubled.toLocaleString()}
            </span>
          )}
        </span>
      )}
      <AlertDialog
        open={asking !== null}
        onOpenChange={(open) => !open && !busy && setAsking(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {asking === 'opt-in'
                ? 'Run it only for people who turn it on?'
                : 'Run it for everyone?'}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {asking === 'opt-in'
                ? 'It stops running for everyone, and runs waiting for files are skipped. People turn it on in Profile › Plugins, with their own settings.'
                : 'It runs on every account’s files, with the settings here.'}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={(event) => {
                event.preventDefault()
                void confirm()
              }}
              disabled={busy}
            >
              {busy && <Loader2 className="animate-spin" />}
              Change
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}

/** Its background part paused itself: what still runs, and Resume. */
function PausedNotice({
  plugin,
  disabled,
  onResume,
}: {
  plugin: PluginDetail
  disabled: boolean
  onResume: () => void
}) {
  return (
    <Alert variant="warning" className="mt-5">
      <AlertTriangle aria-hidden="true" />
      <AlertDescription className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <span>
          Paused after its last {FAILURE_STREAK} runs failed.
          {checksUploads(plugin) && ' Its upload check still runs.'}
          {plugin.actions.length > 0 &&
            !plugin.actionsPausedAt &&
            ' Its actions still work.'}{' '}
          {plugin.held > 0
            ? `${runWords(plugin.held)} ${plugin.held === 1 ? 'is' : 'are'} held until you resume it.`
            : 'New files are held until you resume it.'}
        </span>
        <Button
          size="sm"
          variant="outline"
          onClick={onResume}
          disabled={disabled}
        >
          Resume
        </Button>
      </AlertDescription>
    </Alert>
  )
}

/** Its actions paused themselves and left file menus, with Resume. */
function ActionsPausedNotice({
  actions,
  disabled,
  onResume,
}: {
  actions: string[]
  disabled: boolean
  onResume: () => void
}) {
  return (
    <Alert variant="warning" className="mt-5">
      <AlertTriangle aria-hidden="true" />
      <AlertDescription className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <span>
          {actions.length === 1
            ? `${actions[0]} is paused after failing ${FAILURE_STREAK} times in a row. It’s left out of file menus until you resume it.`
            : `Its actions are paused after failing ${FAILURE_STREAK} times in a row. They’re left out of file menus until you resume them.`}
        </span>
        <Button
          size="sm"
          variant="outline"
          onClick={onResume}
          disabled={disabled}
        >
          Resume
        </Button>
      </AlertDescription>
    </Alert>
  )
}

/** What needs the administrator now: a failing check, a pause, held runs. */
function PluginNotices({
  plugin,
  busy,
  off,
  onResume,
  onRelease,
}: {
  plugin: PluginDetail
  busy: boolean
  off: boolean
  onResume: (part: 'background' | 'actions') => void
  onRelease: (held: 'send' | 'skip') => void
}) {
  const failing = plugin.problem?.startsWith('Failing') ?? false
  return (
    <>
      {failing && plugin.enabled && (
        <Alert variant="warning" className="mt-5">
          <AlertTriangle aria-hidden="true" />
          <AlertDescription>
            Its last {FAILURE_STREAK} checks failed. Uploads are still saved,
            without its changes, until it works again.
          </AlertDescription>
        </Alert>
      )}
      {plugin.pausedAt && (
        <PausedNotice
          plugin={plugin}
          disabled={busy || off}
          onResume={() => onResume('background')}
        />
      )}
      {plugin.actionsPausedAt && (
        <ActionsPausedNotice
          actions={plugin.actions}
          disabled={busy || off}
          onResume={() => onResume('actions')}
        />
      )}
      {!plugin.pausedAt && plugin.enabled && plugin.held > 0 && (
        <Alert variant="info" className="mt-5">
          <Info aria-hidden="true" />
          <AlertDescription className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <span>
              Send {plugin.held.toLocaleString()} held{' '}
              {plugin.held === 1 ? 'run' : 'runs'}?
            </span>
            <span className="flex gap-2">
              <Button
                size="sm"
                variant="outline"
                onClick={() => onRelease('skip')}
                disabled={busy}
              >
                {plugin.held === 1 ? 'Skip it' : 'Skip them'}
              </Button>
              <Button
                size="sm"
                onClick={() => onRelease('send')}
                disabled={busy || off}
              >
                Send
              </Button>
            </span>
          </AlertDescription>
        </Alert>
      )}
    </>
  )
}

function PluginMenu({
  plugin,
  checks,
  onReload,
  onRemoved,
}: {
  plugin: PluginDetail
  checks: PluginDetail[]
  onReload: () => Promise<unknown>
  onRemoved: () => Promise<void>
}) {
  const { toast } = useToast()
  const router = useRouter()
  const [removing, setRemoving] = useState(false)
  const [busy, setBusy] = useState(false)
  // Moves stay within its group: checks for everyone always run first.
  const group = checks.filter((item) => item.audience === plugin.audience)
  const place = group.findIndex((item) => item.id === plugin.id)

  async function checkForUpdate() {
    const checking = toast({ title: 'Checking for an update…' })
    try {
      const read = await apiRequest<Inspected>('/api/plugins/inspect', {
        body: { pluginId: plugin.id, latest: true },
        fallback: 'Could not check for an update.',
      })
      if (!read.ok) {
        checking.update({
          id: checking.id,
          variant: 'destructive',
          title: 'The latest version has problems',
          description: problemWords(read.problems[0]),
        })
        return
      }
      if (read.review.update?.same) {
        checking.update({
          id: checking.id,
          title: `${plugin.name} is up to date`,
        })
        return
      }
      checking.dismiss()
      handOff(updatePage(plugin.id), {
        kind: 'review',
        review: read.review,
        request: { latest: true },
      })
      router.push(updatePage(plugin.id))
    } catch (error) {
      checking.update({
        id: checking.id,
        variant: 'destructive',
        title: 'Not checked',
        description: message(error, 'Could not check for an update.'),
      })
    }
  }

  async function move(direction: 'up' | 'down') {
    try {
      await apiRequest(`/api/plugins/${plugin.id}`, {
        method: 'PATCH',
        body: { move: direction },
        fallback: 'Could not move this plugin.',
      })
      await onReload()
    } catch (error) {
      toast({
        variant: 'destructive',
        title: 'Not moved',
        description: message(error, 'Could not move this plugin.'),
      })
    }
  }

  async function remove() {
    setBusy(true)
    try {
      await apiRequest(`/api/plugins/${plugin.id}`, {
        method: 'DELETE',
        fallback: 'Could not remove this plugin.',
      })
      setRemoving(false)
      toast({ title: `${plugin.name} removed` })
      await onRemoved()
    } catch (error) {
      toast({
        variant: 'destructive',
        title: 'Not removed',
        description: message(error, 'Could not remove this plugin.'),
      })
    }
    setBusy(false)
  }

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            aria-label={`More for ${plugin.name}`}
          >
            <MoreHorizontal className="h-4 w-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-48">
          {place > 0 && (
            <DropdownMenuItem onSelect={() => move('up')}>
              <ArrowUp />
              Move up
            </DropdownMenuItem>
          )}
          {place >= 0 && place < group.length - 1 && (
            <DropdownMenuItem onSelect={() => move('down')}>
              <ArrowDown />
              Move down
            </DropdownMenuItem>
          )}
          <DropdownMenuItem asChild>
            <Link href={editPage(plugin.id)}>
              <Code2 />
              Edit code
            </Link>
          </DropdownMenuItem>
          {updatable(plugin.origin) && (
            <DropdownMenuItem onSelect={() => void checkForUpdate()}>
              <RefreshCw />
              Check for update
            </DropdownMenuItem>
          )}
          <DropdownMenuItem asChild>
            <a href={`/api/plugins/${plugin.id}/source`} download>
              <Download />
              Download
            </a>
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            onSelect={() => setRemoving(true)}
            className="text-destructive focus:bg-danger/10 focus:text-destructive"
          >
            <Trash2 />
            Remove
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <AlertDialog open={removing} onOpenChange={setRemoving}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove {plugin.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              {removeWords(plugin)} Files it already changed stay as they are.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={(event) => {
                event.preventDefault()
                void remove()
              }}
              disabled={busy}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {busy && <Loader2 className="animate-spin" />}
              Remove
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}

function PluginSettings({
  plugin,
  onChange,
}: {
  plugin: PluginDetail
  onChange: (plugin: PluginDetail) => void
}) {
  const { toast } = useToast()
  const [draft, setDraft] = useState(() => draftFor(plugin.settings))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const saved = draftFor(plugin.settings)
  const dirty = Object.keys(draft).some((name) => draft[name] !== saved[name])

  async function save() {
    setSaving(true)
    setError('')
    try {
      const updated = await apiRequest<PluginDetail>(
        `/api/plugins/${plugin.id}`,
        {
          method: 'PATCH',
          body: { settings: valuesFor(plugin.settings, draft) },
          fallback: 'Could not save these settings.',
        }
      )
      onChange(updated)
      setDraft(draftFor(updated.settings))
      toast({ title: 'Settings saved' })
    } catch (failure) {
      setError(message(failure, 'Could not save these settings.'))
    }
    setSaving(false)
  }

  return (
    <section className={pagePanelClassName} aria-labelledby="plugin-settings">
      <h2
        id="plugin-settings"
        className={cn(
          'text-base font-semibold',
          plugin.audience === 'everyone' && 'mb-5'
        )}
      >
        Settings
      </h2>
      {plugin.audience === 'opt-in' && (
        <p className="mb-5 mt-1 text-pretty text-sm text-muted-foreground">
          Each person who turns it on fills in their own. These are used if it
          runs for everyone again.
        </p>
      )}
      <SettingsFields
        rows={plugin.settings}
        draft={draft}
        onChange={(name, value) =>
          setDraft((current) => ({ ...current, [name]: value }))
        }
        idPrefix={`plugin-${plugin.id}`}
        disabled={saving}
      />
      {(dirty || error) && (
        <SaveBar
          className="mt-6 px-4 sm:px-5"
          tone={error ? undefined : 'unsaved'}
          title={error ? 'Not saved' : 'Unsaved changes'}
          description={
            error ? (
              <span role="alert" className="text-destructive">
                {error}
              </span>
            ) : undefined
          }
        >
          <Button
            variant="outline"
            onClick={() => {
              setDraft(saved)
              setError('')
            }}
            disabled={saving}
          >
            Undo
          </Button>
          <Button onClick={save} disabled={saving || !dirty}>
            {saving && <Loader2 className="animate-spin" />}
            Save
          </Button>
        </SaveBar>
      )}
    </section>
  )
}

const tone: Record<RunView['outcome'], string> = {
  changed: 'bg-success',
  unchanged: 'bg-muted-foreground/40',
  refused: 'bg-info',
  skipped: 'bg-warning',
  failed: 'bg-danger',
  // Not finished: an open ring.
  waiting: 'border border-muted-foreground/70',
}

/** "1 run", "12 runs". */
const runWords = (count: number) =>
  `${count.toLocaleString()} ${count === 1 ? 'run' : 'runs'}`

/** "Just now", then "5 minutes ago". */
function ago(at: string) {
  const when = new Date(at)
  return Date.now() - when.getTime() < 60_000
    ? 'Just now'
    : formatDistanceToNowStrict(when, { addSuffix: true })
}

function readRuns(
  pluginId: string,
  failed: boolean,
  before: string | undefined,
  signal: AbortSignal
) {
  const query = new URLSearchParams()
  if (failed) query.set('failed', '1')
  if (before) query.set('before', before)
  return apiRequest<RunPage>(`/api/plugins/${pluginId}/runs?${query}`, {
    fallback: 'Could not load activity.',
    signal,
  })
}

const duration = (ms: number | null) =>
  ms === null ? null : ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${ms} ms`

function Activity({
  plugin,
  initial,
}: {
  plugin: PluginDetail
  initial: RunPage | null
}) {
  const [failedOnly, setFailedOnly] = useState(false)
  const [page, setPage] = useState<RunPage | null>(initial)
  const [loading, setLoading] = useState(initial === null)
  const [error, setError] = useState('')
  const [open, setOpen] = useState<string | null>(null)

  // Only the latest request lands: a filter change abandons the one before.
  const request = useRef<AbortController | null>(null)

  function settle(
    controller: AbortController,
    answer: Promise<RunPage>,
    more: boolean
  ) {
    return answer.then(
      (next) => {
        setPage((current) =>
          more && current
            ? { runs: [...current.runs, ...next.runs], next: next.next }
            : next
        )
        setLoading(false)
      },
      (failure: unknown) => {
        if (controller.signal.aborted) return
        setError(message(failure, 'Could not load activity.'))
        setLoading(false)
      }
    )
  }

  function load(failed: boolean, before?: string) {
    request.current?.abort()
    const controller = new AbortController()
    request.current = controller
    setLoading(true)
    setError('')
    void settle(
      controller,
      readRuns(plugin.id, failed, before, controller.signal),
      Boolean(before)
    )
  }

  // A plugin picked after the page loaded reads its first page here.
  const unread = initial === null
  useEffect(() => {
    if (!unread) return
    const controller = new AbortController()
    request.current = controller
    void settle(
      controller,
      readRuns(plugin.id, false, undefined, controller.signal),
      false
    )
    return () => controller.abort()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, for the plugin this panel was mounted for
  }, [unread])

  function filter(failed: boolean) {
    if (failed === failedOnly) return
    setFailedOnly(failed)
    setPage(null)
    load(failed)
  }

  const runs = page?.runs ?? []
  return (
    <section className={pagePanelClassName} aria-labelledby="plugin-activity">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <h2 id="plugin-activity" className="text-base font-semibold">
          Activity
        </h2>
        <div
          role="radiogroup"
          aria-label="Show"
          className="inline-flex rounded-lg border border-control p-0.5 text-xs"
        >
          {(['All', 'Failed'] as const).map((label) => {
            const active = (label === 'Failed') === failedOnly
            return (
              <button
                key={label}
                type="button"
                role="radio"
                aria-checked={active}
                onClick={() => filter(label === 'Failed')}
                className={cn(
                  'rounded-md px-2.5 py-1 font-medium transition-colors',
                  active
                    ? 'bg-accent text-accent-foreground'
                    : 'text-muted-foreground hover:text-foreground'
                )}
              >
                {label}
              </button>
            )
          })}
        </div>
      </div>
      {error && (
        <p role="alert" className="mb-3 text-sm text-destructive">
          {error}
        </p>
      )}
      {runs.length === 0 && !loading && !error ? (
        <p className="border-t border-border/60 pt-4 text-sm text-muted-foreground">
          {failedOnly
            ? 'No failed runs.'
            : plugin.enabled
              ? 'Nothing yet. It runs on the next upload.'
              : 'Nothing yet.'}
        </p>
      ) : (
        <ul className="divide-y divide-border/60 border-t border-border/60">
          {runs.map((run) => (
            <RunRow
              key={run.id}
              run={run}
              open={open === run.id}
              onToggle={() => setOpen(open === run.id ? null : run.id)}
            />
          ))}
        </ul>
      )}
      {loading && (
        <p className="flex items-center gap-2 pt-3 text-xs text-muted-foreground">
          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
          Loading
        </p>
      )}
      {page?.next && !loading && (
        <div className="mt-1 border-t border-border/60 pt-3">
          <button
            type="button"
            onClick={() => load(failedOnly, page.next ?? undefined)}
            className="text-xs font-medium text-muted-foreground hover:text-foreground"
          >
            Show older
          </button>
        </div>
      )}
    </section>
  )
}

function RunRow({
  run,
  open,
  onToggle,
}: {
  run: RunView
  open: boolean
  onToggle: () => void
}) {
  const more =
    run.status === 'failed' ||
    run.requests.length > 0 ||
    Boolean(run.detail && (run.detail.text || run.detail.logs.length))
  const grid =
    'grid w-full grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-x-3 gap-y-1 text-left'
  return (
    <li className="py-3">
      {more ? (
        <button
          type="button"
          aria-expanded={open}
          onClick={onToggle}
          className={cn(
            grid,
            'rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
          )}
        >
          <RunSummary run={run} open={open} more />
        </button>
      ) : (
        <div className={grid}>
          <RunSummary run={run} open={false} more={false} />
        </div>
      )}
      {more && open && <RunDetail run={run} />}
    </li>
  )
}

/** A run's line: what came of it, the file and owner, when and how long. */
function RunSummary({
  run,
  open,
  more,
}: {
  run: RunView
  open: boolean
  more: boolean
}) {
  const subject = [run.file?.name, run.owner?.name].filter(Boolean).join(' · ')
  const took = duration(run.durationMs)
  return (
    <>
      <span
        aria-hidden="true"
        className={cn('mt-1.5 h-2 w-2 rounded-full', tone[run.outcome])}
      />
      <span className="min-w-0">
        <span className="block truncate text-sm font-medium">
          {run.summary}
        </span>
        {run.notes.map((note) => (
          <span key={note} className="block text-xs text-warning">
            {note}
          </span>
        ))}
        {subject && (
          <span className="mt-0.5 block break-words text-xs text-muted-foreground">
            {subject}
          </span>
        )}
      </span>
      <span className="flex items-center gap-2 text-right">
        <span className="text-xs tabular-nums text-muted-foreground">
          <span className="block" suppressHydrationWarning>
            {ago(run.at)}
          </span>
          {took && <span className="block">{took}</span>}
        </span>
        {more && (
          <ChevronDown
            aria-hidden="true"
            className={cn(
              'h-4 w-4 text-muted-foreground transition-transform',
              open && 'rotate-180'
            )}
          />
        )}
      </span>
    </>
  )
}

/**
 * An opened run: the requests it sent, where it failed, and what the plugin
 * chose and logged, which only the file's owner sees.
 */
function RunDetail({ run }: { run: RunView }) {
  return (
    <div className="ml-5 mt-3 space-y-2">
      {run.requests.length > 0 && (
        <ul className="space-y-0.5 font-mono text-xs text-muted-foreground">
          {run.requests.map((request, index) => (
            // react-doctor-disable-next-line react-doctor/no-array-index-as-key -- requests are listed in the order they were sent
            <li key={index} className="break-words">
              {request.method} {request.host} · {request.status ?? 'no answer'}
            </li>
          ))}
        </ul>
      )}
      {run.errorAt && (
        <p className="text-sm text-destructive">
          At line {run.errorAt.line}
          {run.errorAt.column !== null && `, column ${run.errorAt.column}`}
        </p>
      )}
      {run.detail ? (
        <>
          {run.detail.error && (
            <p className="break-words text-sm text-destructive">
              {run.detail.error}
            </p>
          )}
          {run.detail.text && (
            <p className="break-words text-sm">{run.detail.text}</p>
          )}
          {run.detail.logs.length > 0 && (
            <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-border/60 bg-muted/40 p-3 font-mono text-xs leading-relaxed text-muted-foreground">
              {run.detail.logs.join('\n')}
            </pre>
          )}
        </>
      ) : (
        <p className="text-xs text-muted-foreground">
          What it chose and logged is shown only to{' '}
          {run.owner?.name ?? 'the uploader'}.
        </p>
      )}
    </div>
  )
}

function NoPlugins({ examples }: { examples: ExampleSummary[] }) {
  return (
    <section className={pagePanelClassName} aria-labelledby="no-plugins">
      <h2 id="no-plugins" className="text-base font-semibold">
        No plugins yet
      </h2>
      <p className="mt-1 text-sm text-muted-foreground">
        A plugin can sort, tag or refuse uploads, or post new files somewhere.
        Start with one that comes with Flare.
      </p>
      <ul className="mt-5 grid gap-3 sm:grid-cols-2">
        {examples.map((example) => (
          <li key={example.key}>
            <ExampleLink example={example} />
          </li>
        ))}
      </ul>
    </section>
  )
}
