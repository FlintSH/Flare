'use client'

/**
 * The review every install and update ends on: what the plugin can do, its
 * settings, its author's tests and its source, then Install. An update
 * leads with what's new and shows the changes to the source.
 */
import { useState } from 'react'

import Link from 'next/link'
import { useRouter } from 'next/navigation'

import { AlertTriangle, ChevronDown, Info, Loader2 } from 'lucide-react'

import { pagePanelClassName } from '@/components/layout/page-header'
import { SaveBar } from '@/components/shared/save-bar'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { NativeSelect } from '@/components/ui/native-select'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'

import { RefusedRequest, apiRequest } from '@/lib/client/request'
import type { Inspected, PluginReview } from '@/lib/plugins/install'
import { originWords } from '@/lib/plugins/origin'
import { type Replaces, editDraftPage } from '@/lib/plugins/paths'
import { hostList } from '@/lib/plugins/policy'
import type { PluginDetail } from '@/lib/plugins/service'
import type { TestReport } from '@/lib/plugins/tests'
import { cn } from '@/lib/utils'

import { useToast } from '@/hooks/use-toast'

import { AUDIENCE_WORDS, type Audience } from './audience'
import {
  NEW_PLUGIN,
  editPage,
  editorKey,
  keepEditing,
  pluginPage,
} from './handoff'
import { PluginIcon } from './plugin-icon'
import {
  AuthorTests,
  CodeBlock,
  DiffBlock,
  PluginPowers,
  SettingsFields,
} from './plugin-parts'
import {
  type SettingRow,
  type SettingsDraft,
  draftFor,
  valuesFor,
} from './settings-draft'
import { useLeaveWarning } from './use-leave-warning'

/** What the review was read from, sent again to install or update it. */
export type ReviewRequest =
  | { example: string }
  | { link: string }
  | {
      source: string
      from: 'file' | 'editor'
      name?: string
      /** Edit code on a draft: the draft the code started from. */
      replaces?: Replaces
    }
  | { latest: true }
  | { draft: string }

const lines = (text: string) => text.replace(/\n$/, '').split('\n').length

export function ReviewPlugin({
  review: first,
  request,
  off,
}: {
  review: PluginReview
  request: ReviewRequest
  /** `FLARE_PLUGINS=off`: it can be installed, but not turned on. */
  off: boolean
}) {
  const [review, setReview] = useState(first)
  const [reads, setReads] = useState(0)
  const pluginId = review.update?.pluginId

  // After a 409, the plugin changed under the review: read it again.
  async function reload() {
    const read = await apiRequest<Inspected>('/api/plugins/inspect', {
      body:
        'latest' in request
          ? { pluginId, latest: true }
          : 'draft' in request
            ? request
            : { ...request, ...(pluginId && { pluginId }) },
      fallback: 'Could not read the plugin again.',
    })
    if (!read.ok) throw new Error('This plugin has problems now.')
    setReview(read.review)
    setReads((count) => count + 1)
  }

  return (
    <Review
      key={reads}
      review={review}
      request={request}
      off={off}
      onReload={reload}
    />
  )
}

function Review({
  review,
  request,
  off,
  onReload,
}: {
  review: PluginReview
  request: ReviewRequest
  off: boolean
  onReload: () => Promise<void>
}) {
  const router = useRouter()
  const { toast } = useToast()
  const { manifest, update } = review
  const fromEditor = 'from' in request && request.from === 'editor'
  // The editor's code still lives only in this tab.
  useLeaveWarning(fromEditor)
  const newer = newerVersion(review)
  const [secrets, setSecrets] = useState<SecretsChoice>('')
  const rows = askedRows(review)
  const replaced =
    secrets === 'clear' && update?.secrets
      ? settingRows(manifest, update.secrets.names)
      : []
  const [edits, setDraft] = useState<SettingsDraft>({})
  const draft = { ...draftFor([...rows, ...replaced]), ...edits }
  const entered = () => valuesFor([...rows, ...replaced], draft)
  const setValue = (name: string, value: string | boolean) =>
    setDraft((current) => ({ ...current, [name]: value }))
  const [busy, setBusy] = useState<Busy>(null)
  const [error, setError] = useState('')
  const [changed, setChanged] = useState(false)
  // Installing: who it will run for. A suggestion is offered by default.
  const [audience, setAudience] = useState<Audience>(
    review.draft?.suggested ? 'opt-in' : 'everyone'
  )

  // Installs or updates, then opens the plugin's page.
  async function save(
    busyWith: Exclude<Busy, null | 'discard'>,
    url: string,
    body: object
  ) {
    setBusy(busyWith)
    setError('')
    try {
      const plugin = await apiRequest<PluginDetail>(url, {
        body,
        fallback: SAVE_FALLBACK[busyWith],
      })
      if (fromEditor) keepEditing(editorFor(request, update), null)
      toast(
        update
          ? { title: `${plugin.name} updated` }
          : {
              title: `${plugin.name} installed`,
              description: installedWords(manifest, busyWith === 'on'),
            }
      )
      router.push(pluginPage(plugin.id))
    } catch (failure) {
      if (failure instanceof RefusedRequest && failure.status === 409)
        setChanged(failure.message.includes('changed since'))
      setError(
        failure instanceof Error ? failure.message : SAVE_FALLBACK[busyWith]
      )
      setBusy(null)
    }
  }

  const install = (enabled: boolean) =>
    save(enabled ? 'on' : 'off', '/api/plugins', {
      ...request,
      sourceHash: review.sourceHash,
      enabled,
      settings: entered(),
      audience,
    })

  function apply() {
    if (!update) return
    if (update.secrets && !secrets) {
      setError('Choose whether to keep your saved secret.')
      return
    }
    void save('update', `/api/plugins/${update.pluginId}/update`, {
      ...nextVersion(request, review),
      sourceHash: review.sourceHash,
      installedHash: update.installedHash,
      settingsHash: update.settingsHash,
      settings: entered(),
      ...(secrets && { secrets }),
    })
  }

  const onDiscard = useDiscard(review.draft?.id, setBusy, setError)

  const runTests = () =>
    apiRequest<TestReport>('/api/plugins/try', {
      body: testBody(request, review, entered()),
      fallback: 'Could not run the tests.',
    })

  const problem = error ? (
    <Problem error={error} changed={changed} onReload={onReload} />
  ) : null

  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <ReviewHeader review={review} request={request} newer={newer} />
      <Notices review={review} newer={newer} />

      {update?.secrets && (
        <ReplaceSecrets
          secrets={update.secrets}
          choice={secrets}
          onChoose={setSecrets}
          rows={replaced}
          draft={draft}
          onChange={setValue}
        />
      )}

      <section className={pagePanelClassName} aria-labelledby="plugin-powers">
        <h2 id="plugin-powers" className="mb-4 text-base font-semibold">
          What it can do
        </h2>
        <PluginPowers
          runsFor={
            update ? (
              review.runsFor
            ) : (
              <RunsForChoice
                value={audience}
                onChange={setAudience}
                disabled={busy !== null}
              />
            )
          }
          powers={review.powers}
          notes={
            update?.storeCleared
              ? { onFileReady: 'What it kept is cleared.' }
              : undefined
          }
        />
      </section>

      {rows.length > 0 && (
        <ReviewSettings
          review={review}
          rows={rows}
          draft={draft}
          onChange={setValue}
          optIn={!update && audience === 'opt-in'}
        />
      )}

      <AuthorTests
        cases={review.tests}
        run={runTests}
        off={off}
        saved={review.draft?.tests}
      />

      <SourceSection review={review} />

      <ReviewActions
        review={review}
        newer={newer}
        off={off}
        busy={busy}
        problem={problem}
        onInstall={install}
        onApply={apply}
        onDiscard={onDiscard}
      />
    </div>
  )
}

type Busy = 'on' | 'off' | 'update' | 'discard' | null

const DISCARD_FAILED = 'Could not discard the draft.'

/** Discard draft: off Waiting for review, back to the list. */
function useDiscard(
  id: string | undefined,
  setBusy: (busy: Busy) => void,
  setError: (error: string) => void
) {
  const router = useRouter()
  const { toast } = useToast()
  if (!id) return undefined
  return async () => {
    setBusy('discard')
    setError('')
    try {
      await apiRequest(`/api/plugins/drafts/${id}`, {
        method: 'DELETE',
        fallback: DISCARD_FAILED,
      })
      toast({ title: 'Draft discarded' })
      router.push('/dashboard/plugins')
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : DISCARD_FAILED)
      setBusy(null)
    }
  }
}

/** The bar at the bottom: install, update, or a draft with nothing to update. */
function ReviewActions({
  review,
  newer,
  off,
  busy,
  problem,
  onInstall,
  onApply,
  onDiscard,
}: {
  review: PluginReview
  newer: string | null
  off: boolean
  busy: Busy
  problem: React.ReactNode
  onInstall: (enabled: boolean) => void
  onApply: () => void
  onDiscard?: () => void
}) {
  const { update } = review
  if (update?.same)
    return onDiscard ? (
      <SaveBar sticky title="Nothing to update" description={problem}>
        <DiscardButton busy={busy} onDiscard={onDiscard} />
      </SaveBar>
    ) : null
  if (review.installedId) return null
  return update ? (
    <UpdateBar
      update={update}
      newer={newer}
      busy={busy}
      problem={problem}
      onApply={onApply}
      onDiscard={onDiscard}
    />
  ) : (
    <InstallBar
      name={review.manifest.name}
      off={off}
      busy={busy}
      problem={problem}
      onInstall={onInstall}
      onDiscard={onDiscard}
    />
  )
}

/** What applying sends for the version under review. */
function nextVersion(request: ReviewRequest, review: PluginReview) {
  if ('latest' in request) return { latest: true }
  if ('draft' in request) return { draft: request.draft }
  return {
    source: review.source,
    from: 'editor',
    ...('replaces' in request && { replaces: request.replaces }),
  }
}

/** The editor a review came from, for its code left there. */
function editorFor(request: ReviewRequest, update: PluginReview['update']) {
  return editorKey(
    update?.pluginId ?? null,
    'replaces' in request ? request.replaces?.id : undefined
  )
}

function DiscardButton({
  busy,
  onDiscard,
}: {
  busy: Busy
  onDiscard: () => void
}) {
  return (
    <Button variant="ghost" onClick={onDiscard} disabled={busy !== null}>
      {busy === 'discard' && <Loader2 className="animate-spin" />}
      Discard draft
    </Button>
  )
}

/**
 * A draft Flare can't read any more, for example after an upgrade that
 * reads plugins more strictly: fix it in the editor, or discard it.
 */
export function UnreadableDraft({ id }: { id: string }) {
  const [busy, setBusy] = useState<Busy>(null)
  const [error, setError] = useState('')
  const onDiscard = useDiscard(id, setBusy, setError)
  return (
    <div className="mx-auto max-w-3xl space-y-3">
      <Alert variant="info">
        <AlertDescription>
          Flare can’t read this draft any more.
        </AlertDescription>
      </Alert>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button asChild variant="outline">
          {/* The new plugin's editor sends it on to its plugin's, if it has one. */}
          <Link href={editDraftPage(id, null)}>Edit code</Link>
        </Button>
        {onDiscard && <DiscardButton busy={busy} onDiscard={onDiscard} />}
      </div>
    </div>
  )
}

/** The version an update moves to, when it's a new version number. */
function newerVersion({ manifest, update }: PluginReview) {
  return update && update.installedVersion !== manifest.version
    ? manifest.version
    : null
}

const SAVE_FALLBACK = {
  on: 'Could not install this plugin.',
  off: 'Could not install this plugin.',
  update: 'Could not update this plugin.',
}

function settingRows(
  manifest: PluginReview['manifest'],
  names: string[]
): SettingRow[] {
  return names.map((name) => {
    const field = manifest.settings[name]
    return {
      name,
      field,
      value: 'default' in field ? (field.default ?? null) : null,
    }
  })
}

/**
 * The settings a review asks for: all of them on install. An update keeps
 * the settings it had, so it asks only for new ones.
 */
function askedRows({ manifest, update }: PluginReview) {
  const names = Object.keys(manifest.settings)
  if (!update) return settingRows(manifest, names)
  const asked = new Set(update.askSettings)
  return settingRows(
    manifest,
    names.filter((name) => asked.has(name))
  )
}

/** Author tests run on the example by its key, or on the reviewed source. */
function testBody(
  request: ReviewRequest,
  review: PluginReview,
  settings: Record<string, unknown>
) {
  if ('example' in request) return { example: request.example, settings }
  return {
    source: review.source,
    ...(review.update && { pluginId: review.update.pluginId }),
    settings,
  }
}

function InstallBar({
  name,
  off,
  busy,
  problem,
  onInstall,
  onDiscard,
}: {
  name: string
  off: boolean
  busy: Busy
  problem: React.ReactNode
  onInstall: (enabled: boolean) => void
  /** Reviewing a draft. */
  onDiscard?: () => void
}) {
  return (
    <SaveBar
      sticky
      title={`Install ${name}`}
      description={
        problem ??
        (off
          ? 'Plugins are off on this server, so it can only be installed off.'
          : undefined)
      }
    >
      {onDiscard && <DiscardButton busy={busy} onDiscard={onDiscard} />}
      <Button
        variant="outline"
        onClick={() => onInstall(false)}
        disabled={busy !== null}
      >
        {busy === 'off' && <Loader2 className="animate-spin" />}
        Install off
      </Button>
      <Button onClick={() => onInstall(true)} disabled={busy !== null || off}>
        {busy === 'on' && <Loader2 className="animate-spin" />}
        Install and turn on
      </Button>
    </SaveBar>
  )
}

function UpdateBar({
  update,
  newer,
  busy,
  problem,
  onApply,
  onDiscard,
}: {
  update: Update
  newer: string | null
  busy: Busy
  problem: React.ReactNode
  onApply: () => void
  /** Reviewing a draft. */
  onDiscard?: () => void
}) {
  return (
    <SaveBar
      sticky
      title={newer ? `Update to ${newer}` : 'Apply these changes'}
      description={problem ?? keptWords(update)}
    >
      {onDiscard ? (
        <DiscardButton busy={busy} onDiscard={onDiscard} />
      ) : (
        <Button variant="outline" asChild>
          <Link href={pluginPage(update.pluginId)}>Not now</Link>
        </Button>
      )}
      <Button onClick={onApply} disabled={busy !== null}>
        {busy === 'update' && <Loader2 className="animate-spin" />}
        {newer ? 'Update' : 'Apply'}
      </Button>
    </SaveBar>
  )
}

type Update = NonNullable<PluginReview['update']>
type SecretsChoice = 'keep' | 'clear' | ''

function installedWords(manifest: PluginReview['manifest'], enabled: boolean) {
  if (!enabled) return 'Turn it on from its page when you’re ready.'
  return manifest.hooks.includes('onUpload')
    ? 'It checks uploads from now on.'
    : 'It runs for new files from now on.'
}

/** What an update keeps, and what it doesn't. */
function keptWords(update: Update) {
  const runs = update.waiting === 1 ? 'run' : 'runs'
  return [
    update.resetSettings.length
      ? 'Activity and the other settings are kept.'
      : 'Settings and activity are kept.',
    update.waiting > 0 &&
      `${update.waiting} waiting ${runs} from ${update.installedVersion} ${update.waiting === 1 ? 'is' : 'are'} cancelled.`,
    update.detaches && 'It won’t get updates from where it came from any more.',
    update.people && peopleWords(update.people),
  ]
    .filter(Boolean)
    .join(' ')
}

/** What an update does for the people who turned it on themselves. */
function peopleWords({
  on,
  secretsCleared,
  turnedOff,
}: NonNullable<Update['people']>) {
  if (!on) return ''
  const of = (count: number) =>
    count === on ? (on === 1 ? 'them' : 'all of them') : `${count} of them`
  return [
    `${on.toLocaleString()} ${on === 1 ? 'person has' : 'people have'} it on, and their settings carry over.`,
    secretsCleared > 0 &&
      `Saved secrets are cleared for ${of(secretsCleared)}, since it can send to new websites.`,
    turnedOff > 0 &&
      `It turns off for ${of(turnedOff)} until they fill in a setting it now requires.`,
  ]
    .filter(Boolean)
    .join(' ')
}

/** Installing a plugin: Runs for, as a choice. */
function RunsForChoice({
  value,
  onChange,
  disabled,
}: {
  value: Audience
  onChange: (audience: Audience) => void
  disabled: boolean
}) {
  return (
    <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <label htmlFor="review-audience">Runs for</label>
      <NativeSelect
        id="review-audience"
        value={value}
        onChange={(event) => onChange(event.target.value as Audience)}
        disabled={disabled}
        className="h-7 w-auto text-xs"
      >
        {Object.entries(AUDIENCE_WORDS).map(([key, label]) => (
          <option key={key} value={key}>
            {label}
          </option>
        ))}
      </NativeSelect>
    </span>
  )
}

/**
 * On install, every setting. On update, only the ones it asks about, and
 * which saved values it doesn't accept.
 */
function ReviewSettings({
  review: { manifest, update },
  rows,
  draft,
  onChange,
  optIn,
}: {
  review: PluginReview
  rows: SettingRow[]
  draft: SettingsDraft
  onChange: (name: string, value: string | boolean) => void
  /** Installing it for people who turn it on: these are only a fallback. */
  optIn: boolean
}) {
  const reset = (update?.resetSettings ?? []).map(
    (name) => manifest.settings[name].label
  )
  return (
    <section className={pagePanelClassName} aria-labelledby="plugin-settings">
      <h2 id="plugin-settings" className="text-base font-semibold">
        {update ? 'Settings to check' : 'Settings'}
      </h2>
      {reset.length > 0 && (
        <p className="mt-1 text-sm text-muted-foreground">
          This version doesn’t accept the saved {hostList(reset)}.
        </p>
      )}
      {optIn && (
        <p className="mt-1 text-sm text-muted-foreground">
          Each person who turns it on fills in their own. These are used if it
          runs for everyone.
        </p>
      )}
      <div className="mt-5">
        <SettingsFields
          rows={rows}
          draft={draft}
          onChange={onChange}
          idPrefix="review"
        />
      </div>
    </section>
  )
}

/**
 * Where it came from, under the title: an agent's draft names the agent,
 * a suggestion who suggested it, a draft saved in the editor who saved it.
 */
function fromWords(review: PluginReview) {
  if (review.draft && review.from.kind === 'editor')
    return `Saved by ${review.draft.by}`
  if (review.update && review.from.kind === 'editor') return 'Edited here'
  return originWords(review.from)
}

function ReviewHeader({
  review,
  request,
  newer,
}: {
  review: PluginReview
  request: ReviewRequest
  newer: string | null
}) {
  const { manifest, update } = review
  const fromEditor = 'from' in request && request.from === 'editor'
  const back = backTo(review, request)
  const versions =
    update && newer ? `${update.installedVersion} → ${newer}` : manifest.version
  const from = fromWords(review)
  // Beside the title, or under it on a phone.
  const edit =
    review.draft && editDraftPage(review.draft.id, update?.pluginId ?? null)
  return (
    <>
      <Link
        href={back}
        className="-ml-1 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
      >
        <ChevronDown className="h-4 w-4 rotate-90" aria-hidden="true" />
        {fromEditor ? 'Editor' : 'Plugins'}
      </Link>
      <header className="flex items-start gap-4 pb-2">
        <PluginIcon name={manifest.icon} size="lg" />
        <div className="min-w-0 flex-1">
          <h1 className="text-2xl font-semibold tracking-tight">
            {update ? `Update ${manifest.name}` : manifest.name}
          </h1>
          {manifest.description && (
            <p className="mt-1.5 text-pretty text-sm text-muted-foreground sm:text-base">
              {manifest.description}
            </p>
          )}
          <p className="mt-2 text-xs text-muted-foreground">
            {versions} · {from}
          </p>
          {edit && (
            <Button
              asChild
              variant="outline"
              size="sm"
              className="mt-3 sm:hidden"
            >
              <Link href={edit}>Edit code</Link>
            </Button>
          )}
        </div>
        {edit && (
          <Button
            asChild
            variant="outline"
            size="sm"
            className="hidden shrink-0 sm:inline-flex"
          >
            <Link href={edit}>Edit code</Link>
          </Button>
        )}
      </header>
    </>
  )
}

/** Back from the review: to the editor it came from, or to Plugins. */
function backTo(review: PluginReview, request: ReviewRequest) {
  const pluginId = review.update?.pluginId ?? null
  if (review.draft) return '/dashboard/plugins'
  if ('replaces' in request && request.replaces)
    return editDraftPage(request.replaces.id, pluginId)
  if ('from' in request && request.from === 'editor')
    return pluginId ? editPage(pluginId) : NEW_PLUGIN
  return pluginId ? pluginPage(pluginId) : '/dashboard/plugins'
}

/** Why there's nothing to install, and what an update adds or stops. */
function Notices({
  review,
  newer,
}: {
  review: PluginReview
  newer: string | null
}) {
  const { manifest, update } = review
  return (
    <>
      {review.installedId && (
        <Alert variant="info">
          <Info aria-hidden="true" />
          <AlertDescription>
            {manifest.name} is already installed. Update it from its page.{' '}
            <Link
              href={pluginPage(review.installedId)}
              className="font-medium underline underline-offset-4"
            >
              Open it
            </Link>
          </AlertDescription>
        </Alert>
      )}

      {update && review.draft?.writtenFor && (
        <Alert variant="warning">
          <AlertTriangle aria-hidden="true" />
          <AlertDescription>
            Written for {review.draft.writtenFor}. {update.installedVersion} is
            installed now, so these changes also undo what changed since.
          </AlertDescription>
        </Alert>
      )}

      {update?.same && (
        <Alert variant="info">
          <Info aria-hidden="true" />
          <AlertDescription>
            This is the version you have. There’s nothing to update.
          </AlertDescription>
        </Alert>
      )}

      {update && update.asks.length > 0 && (
        <Alert variant="warning">
          <AlertTriangle aria-hidden="true" />
          <AlertDescription>
            {newer ?? 'This version'} also wants to {hostList(update.asks)}.{' '}
            {newer ? update.installedVersion : 'The installed version'} keeps
            running until you update.
          </AlertDescription>
        </Alert>
      )}

      {update && update.stops.length > 0 && (
        <Alert variant="info">
          <Info aria-hidden="true" />
          <AlertDescription>{update.stops.join('. ')}.</AlertDescription>
        </Alert>
      )}
    </>
  )
}

/** An update that could send a saved secret somewhere new asks first. */
function ReplaceSecrets({
  secrets,
  choice,
  onChoose,
  rows,
  draft,
  onChange,
}: {
  secrets: NonNullable<Update['secrets']>
  choice: SecretsChoice
  onChoose: (choice: SecretsChoice) => void
  rows: SettingRow[]
  draft: SettingsDraft
  onChange: (name: string, value: string | boolean) => void
}) {
  return (
    <Alert variant="warning">
      <AlertTriangle aria-hidden="true" />
      <AlertDescription className="space-y-3">
        <p>
          Your saved {hostList(secrets.labels)} could also be sent to{' '}
          {hostList(secrets.hosts)}.
        </p>
        <RadioGroup
          value={choice}
          onValueChange={(value) => onChoose(value as SecretsChoice)}
          aria-label="Your saved secret"
          className="gap-2"
        >
          <div className="flex items-center gap-2">
            <RadioGroupItem value="keep" id="secrets-keep" />
            <Label htmlFor="secrets-keep" className="font-normal">
              Keep it
            </Label>
          </div>
          <div className="flex items-center gap-2">
            <RadioGroupItem value="clear" id="secrets-clear" />
            <Label htmlFor="secrets-clear" className="font-normal">
              Enter a new one
            </Label>
          </div>
        </RadioGroup>
        {rows.length > 0 && (
          <SettingsFields
            rows={rows}
            draft={draft}
            onChange={onChange}
            idPrefix="replace"
          />
        )}
      </AlertDescription>
    </Alert>
  )
}

/** The source, or for an update the changes to it, behind a toggle. */
function SourceSection({ review }: { review: PluginReview }) {
  const { update } = review
  const changes = update && !update.same
  const [shown, setShown] = useState(Boolean(update))
  // Null too when only line endings changed: there's no line to show.
  const diff = changes && update.diff?.hunks.length ? update.diff : null
  const summary = diff
    ? `${diff.added} ${diff.added === 1 ? 'line' : 'lines'} added, ${diff.removed} removed`
    : changes && update.diff
      ? 'Only line endings changed'
      : `${lines(review.source)} lines · SHA-256 ${review.sourceHash.slice(0, 8)}…${review.sourceHash.slice(-4)}`
  return (
    <section className={cn(pagePanelClassName, 'p-0 sm:p-0')}>
      <button
        type="button"
        aria-expanded={shown}
        aria-controls="plugin-source"
        onClick={() => setShown((open) => !open)}
        className="flex w-full items-center justify-between gap-3 rounded-2xl px-4 py-4 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:px-6"
      >
        <span className="min-w-0">
          <span className="block text-base font-semibold">
            {changes ? 'Changes' : 'Source'}
          </span>
          <span className="mt-1 block break-all text-xs text-muted-foreground">
            {summary}
          </span>
        </span>
        <ChevronDown
          aria-hidden="true"
          className={cn(
            'h-4 w-4 shrink-0 text-muted-foreground transition-transform',
            shown && 'rotate-180'
          )}
        />
      </button>
      {shown && (
        <div id="plugin-source" className="border-t border-border/60">
          {diff ? (
            <DiffBlock diff={diff} />
          ) : (
            <>
              {changes && !update.diff && (
                <p className="px-4 pt-3 text-xs text-muted-foreground sm:px-6">
                  Too different to compare line by line. This is the new source.
                </p>
              )}
              <CodeBlock code={review.source} />
            </>
          )}
        </div>
      )}
    </section>
  )
}

function Problem({
  error,
  changed,
  onReload,
}: {
  error: string
  changed: boolean
  onReload: () => Promise<void>
}) {
  const [reading, setReading] = useState(false)
  const [failed, setFailed] = useState('')
  return (
    <span role="alert" className="text-destructive">
      {failed || error}
      {changed && !failed && (
        <>
          {' '}
          <button
            type="button"
            disabled={reading}
            onClick={() => {
              setReading(true)
              onReload().catch((failure: unknown) => {
                setFailed(
                  failure instanceof Error
                    ? failure.message
                    : 'Could not read the plugin again.'
                )
                setReading(false)
              })
            }}
            className="font-medium underline underline-offset-4"
          >
            Review it again
          </button>
        </>
      )}
    </span>
  )
}
