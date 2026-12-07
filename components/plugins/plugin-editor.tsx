'use client'

/**
 * The plugin editor: the source on the left, Try it on the right (tabs on a
 * phone). Flare reads the source as it's typed and marks the lines it has
 * problems with. Try it runs the unsaved source as a simulation on a sample
 * upload or one of your own files, then its tests; nothing is changed or
 * sent. Review opens the same review every install and update ends on.
 */
import { useEffect, useId, useMemo, useRef, useState } from 'react'

import Link from 'next/link'
import { useRouter } from 'next/navigation'

import CodeMirror, {
  Decoration,
  type DecorationSet,
  EditorView,
  type Extension,
  RangeSetBuilder,
  StateEffect,
  StateField,
} from '@uiw/react-codemirror'
import { ChevronLeft, Loader2, Play } from 'lucide-react'
import { useTheme } from 'next-themes'

import {
  NO_GRAMMAR,
  useCodeGrammar,
} from '@/components/file/viewer/components/code-grammar'
import { codeViewerTheme } from '@/components/file/viewer/components/code-theme'
import { pagePanelClassName } from '@/components/layout/page-header'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { NativeSelect } from '@/components/ui/native-select'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'

import { apiRequest } from '@/lib/client/request'
import { describeChanges } from '@/lib/plugins/changes'
import type { SavedDraft } from '@/lib/plugins/drafts'
import type { Inspected } from '@/lib/plugins/install'
import type {
  PluginHook,
  PluginManifest,
  PluginProblem,
} from '@/lib/plugins/manifest'
import { type ActionEntry, actionFits } from '@/lib/plugins/menu'
import { type Replaces, draftPage } from '@/lib/plugins/paths'
import type { ActionResult } from '@/lib/plugins/results'
import type { TestReport, TrialRun } from '@/lib/plugins/tests'
import { cn } from '@/lib/utils'

import { useToast } from '@/hooks/use-toast'

import {
  INSTALL_PAGE,
  NEW_PLUGIN,
  clearHandoff,
  editorKey,
  handOff,
  keepEditing,
  peekHandoff,
  pluginPage,
  stillEditing,
  updatePage,
} from './handoff'
import { SettingsFields } from './plugin-parts'
import { problemWords } from './problem-words'
import {
  type SettingRow,
  type SettingsDraft,
  draftFor,
  valuesFor,
} from './settings-draft'
import { testOutcome } from './test-words'
import { useLeaveWarning } from './use-leave-warning'

export interface EditedPlugin {
  id: string
  name: string
  version: string
  source: string
}

/** A draft opened with Edit code on its review. */
export type EditedDraft = Replaces & { source: string }

const STARTER = `import { definePlugin } from 'flare-plugin'

export default definePlugin({
  name: 'Tag documents',
  version: '1.0.0',
  description: 'Tags PDFs as documents.',
  permissions: ['files:organize'],

  onUpload(upload) {
    if (upload.type === 'application/pdf') return { tags: ['document'] }
  },

  tests: [
    {
      name: 'Tags a PDF',
      upload: { name: 'invoice.pdf', type: 'application/pdf' },
      expect: { changes: { tags: ['document'] } },
    },
    {
      name: 'Leaves images alone',
      upload: { name: 'photo.png', type: 'image/png' },
      expect: null,
    },
  ],
})
`

const CHECK_AFTER_MS = 500

const WHEN: Record<PluginHook, string> = {
  onUpload: 'Before an upload is saved',
  onFileReady: 'After a file is ready',
}

/** What Try it can run: a hook, or one action (`action:markdown`). */
type When = PluginHook | `action:${string}`

function whenChoices(
  hooks: readonly PluginHook[],
  actions: readonly ActionEntry[]
): Array<{ value: When; words: string }> {
  return [
    ...hooks.map((hook) => ({ value: hook, words: WHEN[hook] })),
    ...actions.map((action) => ({
      value: `action:${action.key}` as const,
      words: `When someone picks ${action.title}`,
    })),
  ]
}

type Trial =
  | { ok: true; run: TrialRun; tests: TestReport }
  | { ok: false; problems: PluginProblem[] }

const NO_PROBLEMS: PluginProblem[] = []

const setProblems = StateEffect.define<PluginProblem[]>()

/** The lines Flare found problems on, tinted until the next check. */
const problemLines = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(lines, transaction) {
    let next = lines.map(transaction.changes)
    for (const effect of transaction.effects) {
      if (!effect.is(setProblems)) continue
      const builder = new RangeSetBuilder<Decoration>()
      const { doc } = transaction.state
      const marked = [
        ...new Set(
          effect.value
            .map((problem) => problem.line)
            .filter(
              (line): line is number =>
                line !== undefined && line >= 1 && line <= doc.lines
            )
        ),
      ].sort((a, b) => a - b)
      for (const line of marked) {
        const at = doc.line(line).from
        builder.add(
          at,
          at,
          Decoration.line({ attributes: { class: 'cm-plugin-problem' } })
        )
      }
      next = builder.finish()
    }
    return next
  },
  provide: (field) => EditorView.decorations.from(field),
})

const EDITOR_LOOK = EditorView.theme({
  '.cm-content, .cm-gutter': { minHeight: '24rem' },
  '.cm-content': { caretColor: 'hsl(var(--foreground))' },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'hsl(var(--foreground))' },
  '.cm-plugin-problem': {
    backgroundColor: 'hsl(var(--destructive) / 0.12)',
    boxShadow: 'inset 2px 0 hsl(var(--destructive))',
  },
  '@media (max-width: 639px)': {
    '.cm-content, .cm-gutter': { minHeight: '18rem' },
  },
})

/** Ctrl+Enter, or ⌘+Enter on Apple devices. */
function isModEnter(event: React.KeyboardEvent) {
  if (event.key !== 'Enter' || event.altKey || event.shiftKey) return false
  const apple = /Mac|iPhone|iPad|iPod/.test(navigator.platform)
  return apple
    ? event.metaKey && !event.ctrlKey
    : event.ctrlKey && !event.metaKey
}

const shortcut = () =>
  typeof navigator !== 'undefined' &&
  /Mac|iPhone|iPad|iPod/.test(navigator.platform)
    ? '⌘+Enter'
    : 'Ctrl+Enter'

const CHECK_FAILED = 'Flare couldn’t check the plugin.'

const errorWords = (failure: unknown, fallback: string) =>
  failure instanceof Error ? failure.message : fallback

/** Reads the source as the editor's, without installing or running it. */
function inspectSource(
  source: string,
  pluginId: string | null,
  signal?: AbortSignal
) {
  return apiRequest<Inspected>('/api/plugins/inspect', {
    body: { source, from: 'editor', ...(pluginId && { pluginId }) },
    signal,
    fallback: CHECK_FAILED,
  })
}

/** Flare reads the source a moment after typing stops. */
function useSourceCheck(source: string, pluginId: string | null) {
  const [checked, setChecked] = useState<{
    source: string
    result: Inspected
  } | null>(null)
  // The last manifest Flare could read, so Try it keeps its place while
  // the code has problems.
  const [readable, setReadable] = useState<PluginManifest | null>(null)
  const [checkError, setCheckError] = useState('')

  useEffect(() => {
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      inspectSource(source, pluginId, controller.signal)
        .then((result) => {
          setChecked({ source, result })
          if (result.ok) setReadable(result.review.manifest)
          setCheckError('')
        })
        .catch((failure: unknown) => {
          if (!controller.signal.aborted)
            setCheckError(errorWords(failure, CHECK_FAILED))
        })
    }, CHECK_AFTER_MS)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [source, pluginId])

  return { checked, setChecked, readable, checkError, setCheckError }
}

function EditorHeader({
  plugin,
  status,
  reviewing,
  canReview,
  onReview,
  canSave,
  saving,
  onSaveDraft,
}: {
  plugin: EditedPlugin | null
  /** Under the title: whether the code is saved, and where. */
  status: string
  reviewing: boolean
  canReview: boolean
  onReview: () => void
  canSave: boolean
  saving: boolean
  onSaveDraft: () => void
}) {
  const busy = reviewing || saving
  return (
    <>
      <Link
        href={plugin ? pluginPage(plugin.id) : '/dashboard/plugins'}
        className="-ml-1 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
      >
        <ChevronLeft className="h-4 w-4" aria-hidden="true" />
        Plugins
      </Link>
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="break-words text-2xl font-semibold tracking-tight">
            {plugin ? plugin.name : 'New plugin'}
          </h1>
          <p className="mt-1 text-xs text-muted-foreground">{status}</p>
        </div>
        <div className="flex gap-2">
          <Button
            variant="outline"
            onClick={onSaveDraft}
            disabled={busy || !canSave}
          >
            {saving && <Loader2 className="animate-spin" />}
            Save draft
          </Button>
          <Button onClick={onReview} disabled={busy || !canReview}>
            {reviewing && <Loader2 className="animate-spin" />}
            Review
          </Button>
        </div>
      </header>
    </>
  )
}

/**
 * Save draft: keeps the code under Waiting for review for later, or for
 * another administrator, and goes back to the list. Problems Flare finds
 * come back to the code.
 */
function useSaveDraft(
  key: string,
  source: string,
  pluginId: string | null,
  draft: EditedDraft | null,
  onProblems: (problems: PluginProblem[]) => void
) {
  const router = useRouter()
  const { toast } = useToast()
  const [saving, setSaving] = useState(false)
  async function saveDraft() {
    setSaving(true)
    let left = false
    try {
      const saved = await apiRequest<SavedDraft>('/api/plugins/drafts', {
        body: {
          source,
          ...(pluginId && { pluginId }),
          ...(draft && { replaces: replacing(draft) }),
        },
        fallback: DRAFT_FAILED,
      })
      if (saved.ok) {
        keepEditing(key, null)
        toast({
          title: 'Draft saved',
          description: 'It’s waiting for review on Plugins.',
        })
        router.push('/dashboard/plugins')
        left = true
      } else onProblems(saved.problems)
    } catch (failure) {
      toast({
        variant: 'destructive',
        title: 'Not saved',
        description: errorWords(failure, DRAFT_FAILED),
      })
    }
    // Still on this page: Save draft can be pressed again.
    if (!left) setSaving(false)
  }
  return { saving, saveDraft }
}

const DRAFT_FAILED = 'Could not save the draft.'

/** Puts the cursor at the start of `line` and scrolls to it. */
function moveTo(editor: EditorView | null, line: number) {
  if (!editor) return
  const { doc } = editor.state
  const at = doc.line(Math.min(Math.max(line, 1), doc.lines)).from
  editor.dispatch({ selection: { anchor: at }, scrollIntoView: true })
  editor.focus()
}

const replacing = ({ id, sourceHash }: EditedDraft): Replaces => ({
  id,
  sourceHash,
})

/** Under the title: whether the code differs from the draft or the installed version. */
function editedWords(
  plugin: EditedPlugin | null,
  draft: EditedDraft | null,
  source: string
) {
  if (draft)
    return source === draft.source
      ? 'Waiting for review'
      : 'Changed since the draft · Not saved'
  if (!plugin) return 'Not saved'
  return source !== plugin.source
    ? `Changed since ${plugin.version} · Not saved`
    : 'No changes'
}

/**
 * What code left for a review was based on: the draft as it was opened, or
 * the installed source. Changed since, the code left behind is dropped.
 */
const baseOf = (plugin: EditedPlugin | null, draft: EditedDraft | null) =>
  draft ? `draft:${draft.sourceHash}` : (plugin?.source ?? null)

/**
 * The source to start from: one handed over (Open in editor), the code
 * left for a review while what it was based on hasn't changed, a draft
 * being edited, or the plugin's own.
 */
function startingSource(
  key: string,
  plugin: EditedPlugin | null,
  draft: EditedDraft | null
) {
  const handed = plugin || draft ? null : peekHandoff(NEW_PLUGIN)
  if (handed?.kind === 'source') return handed.source
  return (
    stillEditing(key, baseOf(plugin, draft)) ??
    draft?.source ??
    plugin?.source ??
    STARTER
  )
}

/** What Try it offers before Flare has read the code. */
const NOT_READ: Pick<PluginManifest, 'hooks' | 'actions' | 'settings'> = {
  hooks: [],
  actions: [],
  settings: {},
}

export function PluginEditor({
  plugin,
  draft,
  reference,
  off,
}: {
  /** The installed plugin being edited, or null for a new one. */
  plugin: EditedPlugin | null
  /** The draft being edited, of a new version of `plugin` or of a new plugin. */
  draft: EditedDraft | null
  /** The handbook's plugin reference for this version of Flare. */
  reference: string
  /** `FLARE_PLUGINS=off`: Try it can't run. */
  off: boolean
}) {
  const router = useRouter()
  const id = useId()
  const key = editorKey(plugin?.id ?? null, draft?.id)
  const [source, setSource] = useState(() => startingSource(key, plugin, draft))
  const pluginId = plugin?.id ?? null
  const { checked, setChecked, readable, checkError, setCheckError } =
    useSourceCheck(source, pluginId)
  const tried = readable ?? NOT_READ
  const [tab, setTab] = useState<'code' | 'try'>('code')
  const [reviewing, setReviewing] = useState(false)
  const view = useRef<EditorView | null>(null)
  const { saving, saveDraft } = useSaveDraft(
    key,
    source,
    pluginId,
    draft,
    (found) => {
      setChecked({ source, result: { ok: false, problems: found } })
      setTab('code')
    }
  )

  const saved = plugin?.source ?? null
  const dirty = saved === null || source !== saved
  // What closing the tab would lose: changes since it opened, or since saved.
  const [opened] = useState(source)
  useLeaveWarning(source !== (draft?.source ?? saved ?? opened))

  useEffect(() => {
    keepEditing(key, null)
    clearHandoff(NEW_PLUGIN)
  }, [key])

  const result = checked?.result
  const problems = result && !result.ok ? result.problems : NO_PROBLEMS
  const current = checked?.source === source

  useEffect(() => {
    view.current?.dispatch({ effects: setProblems.of(problems) })
  }, [problems])

  function jumpTo(line: number) {
    setTab('code')
    moveTo(view.current, line)
  }

  async function review() {
    // The draft as it was saved: its own review, with Flare's test run.
    if (draft && source === draft.source) {
      router.push(draftPage(draft.id))
      return
    }
    setReviewing(true)
    try {
      const read =
        checked && current
          ? checked.result
          : await inspectSource(source, pluginId)
      if (!read.ok) {
        setChecked({ source, result: read })
        setTab('code')
        setReviewing(false)
        return
      }
      keepEditing(key, source, baseOf(plugin, draft))
      const to = pluginId ? updatePage(pluginId) : INSTALL_PAGE
      handOff(to, {
        kind: 'review',
        review: read.review,
        request: {
          source,
          from: 'editor',
          ...(draft && { replaces: replacing(draft) }),
        },
      })
      router.push(pluginId ? `${to}?from=editor` : to)
    } catch (failure) {
      setCheckError(errorWords(failure, CHECK_FAILED))
      setReviewing(false)
    }
  }

  return (
    <div className="mx-auto max-w-7xl space-y-5">
      <EditorHeader
        plugin={plugin}
        status={editedWords(plugin, draft, source)}
        reviewing={reviewing}
        canReview={dirty && problems.length === 0}
        onReview={review}
        canSave={dirty && problems.length === 0 && source !== draft?.source}
        saving={saving}
        onSaveDraft={saveDraft}
      />

      <Tabs
        value={tab}
        onValueChange={(value) => setTab(value as 'code' | 'try')}
      >
        <TabsList className="mb-4 lg:hidden">
          <TabsTrigger value="code">Code</TabsTrigger>
          <TabsTrigger value="try">Try it</TabsTrigger>
        </TabsList>
        <div className="grid min-w-0 gap-6 lg:grid-cols-[minmax(0,1fr)_380px]">
          <TabsContent
            value="code"
            forceMount
            className="mt-0 min-w-0 data-[state=inactive]:hidden lg:data-[state=inactive]:block"
          >
            <CodePanel
              id={id}
              source={source}
              onChange={setSource}
              problems={problems}
              status={checkWords(checkError, current, problems)}
              stale={!current}
              reference={reference}
              onCreate={(editor) => {
                view.current = editor
                editor.dispatch({ effects: setProblems.of(problems) })
              }}
              onTry={() => {
                setTab('try')
                const form = document.getElementById(`${id}-try-form`)
                if (form instanceof HTMLFormElement) form.requestSubmit()
              }}
              onJump={jumpTo}
            />
          </TabsContent>
          <TabsContent
            value="try"
            forceMount
            className="mt-0 min-w-0 data-[state=inactive]:hidden lg:data-[state=inactive]:block"
          >
            <TryIt
              idPrefix={id}
              source={source}
              hooks={tried.hooks}
              actions={tried.actions}
              settings={tried.settings}
              ready={current && result?.ok === true}
              off={off}
              onProblems={(found) => {
                setChecked({ source, result: { ok: false, problems: found } })
                setTab('code')
              }}
            />
          </TabsContent>
        </div>
      </Tabs>
    </div>
  )
}

/** The line above the code: what Flare's last check found. */
function checkWords(
  checkError: string,
  current: boolean,
  problems: PluginProblem[]
) {
  if (checkError) return checkError
  if (!current) return 'Checking…'
  if (!problems.length) return 'No problems'
  return `${problems.length} ${problems.length === 1 ? 'problem' : 'problems'}`
}

function CodePanel({
  id,
  source,
  onChange,
  problems,
  status,
  stale,
  reference,
  onCreate,
  onTry,
  onJump,
}: {
  id: string
  source: string
  onChange: (source: string) => void
  problems: PluginProblem[]
  status: string
  /** Typed since the last check, so its problems may be gone. */
  stale: boolean
  reference: string
  onCreate: (view: EditorView) => void
  onTry: () => void
  onJump: (line: number) => void
}) {
  return (
    <section
      className={cn(pagePanelClassName, 'p-0 sm:p-0')}
      aria-labelledby={`${id}-code`}
    >
      <div className="flex items-center justify-between gap-3 border-b border-border/60 px-4 py-3 sm:px-5">
        <h2 id={`${id}-code`} className="text-sm font-semibold">
          Code
        </h2>
        <p
          className={cn(
            'text-xs',
            problems.length && !stale
              ? 'text-destructive'
              : 'text-muted-foreground'
          )}
          aria-live="polite"
        >
          {status}
        </p>
      </div>
      <SourceEditor
        value={source}
        onChange={onChange}
        onCreate={onCreate}
        onTry={onTry}
        describedBy={`${id}-problems`}
      />
      <div
        id={`${id}-problems`}
        className="border-t border-border/60 px-4 py-3 text-xs sm:px-5"
      >
        {problems.length > 0 && (
          <ul className="mb-3 space-y-1">
            {problems.slice(0, 20).map((problem, index) => (
              // react-doctor-disable-next-line react-doctor/no-array-index-as-key -- problems are replaced together and can repeat
              <li key={index}>
                {problem.line ? (
                  <button
                    type="button"
                    onClick={() => onJump(problem.line ?? 1)}
                    className="text-left text-destructive underline-offset-4 hover:underline"
                  >
                    {problemWords(problem)}
                  </button>
                ) : (
                  <span className="text-destructive">
                    {problemWords(problem)}
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
        <p className="flex flex-wrap justify-between gap-x-4 gap-y-1 text-muted-foreground">
          <span suppressHydrationWarning>{shortcut()} tries it.</span>
          <span className="flex flex-wrap gap-x-4 gap-y-1">
            <a
              href="/api/plugins/types"
              download="flare-plugin.d.ts"
              className="font-medium text-foreground underline-offset-4 hover:underline"
            >
              Download types
            </a>
            <a
              href={reference}
              target="_blank"
              rel="noreferrer"
              className="font-medium text-foreground underline-offset-4 hover:underline"
            >
              Plugin reference
            </a>
          </span>
        </p>
      </div>
    </section>
  )
}

function SourceEditor({
  value,
  onChange,
  onCreate,
  onTry,
  describedBy,
}: {
  value: string
  onChange: (value: string) => void
  onCreate: (view: EditorView) => void
  onTry: () => void
  describedBy: string
}) {
  const grammar = useCodeGrammar('typescript')
  const { resolvedTheme } = useTheme()
  const dark = resolvedTheme !== 'light'
  const extensions = useMemo(
    (): Extension[] => [
      grammar ?? NO_GRAMMAR,
      codeViewerTheme(dark),
      EDITOR_LOOK,
      problemLines,
      EditorView.contentAttributes.of({
        'aria-label': 'Plugin source',
        'aria-describedby': describedBy,
      }),
    ],
    [grammar, dark, describedBy]
  )
  return (
    <div className="[--stage-max:calc(100dvh-16rem)]">
      <CodeMirror
        value={value}
        onChange={onChange}
        onCreateEditor={onCreate}
        extensions={extensions}
        theme="none"
        basicSetup={{
          lineNumbers: true,
          foldGutter: false,
          highlightActiveLine: false,
          highlightActiveLineGutter: false,
          autocompletion: false,
        }}
        onKeyDownCapture={(event) => {
          if (!isModEnter(event)) return
          event.preventDefault()
          event.stopPropagation()
          onTry()
        }}
        className="font-mono text-[13px] sm:text-sm"
      />
    </div>
  )
}

interface FileChoice {
  id: string
  name: string
  mimeType: string
}

const TRY_FAILED = 'Could not try the plugin.'
const FILES_FAILED = 'Could not load your files.'

/** Your recent files, for trying a plugin that runs after a file is ready. */
/**
 * Your 25 newest files, for a run on one of them. For an action, only the
 * ones it appears on.
 */
function useFileChoices(action: ActionEntry | undefined) {
  const [loaded, setFiles] = useState<FileChoice[] | null>(null)
  const [chosen, setChosen] = useState('')
  const [error, setError] = useState('')
  async function load() {
    if (loaded) return
    try {
      const page = await apiRequest<FileChoice[]>('/api/files?limit=25', {
        fallback: FILES_FAILED,
      })
      setFiles(page.map(({ id, name, mimeType }) => ({ id, name, mimeType })))
    } catch (failure) {
      setFiles([])
      setError(errorWords(failure, FILES_FAILED))
    }
  }
  const files = action
    ? loaded?.filter((file) =>
        actionFits(action.for, { type: file.mimeType, name: file.name })
      )
    : loaded
  return {
    files: files ?? null,
    fileId: files?.some((file) => file.id === chosen)
      ? chosen
      : (files?.[0]?.id ?? ''),
    choose: setChosen,
    load,
    error,
    /** Said when none of the files is one it can run on. */
    none: action
      ? `None of your newest files is one ${action.title} works on.`
      : 'Upload a file first.',
  }
}

/** Runs the unsaved source once as a simulation, then its tests. */
function useTrial(onProblems: (problems: PluginProblem[]) => void) {
  const [running, setRunning] = useState(false)
  const [error, setError] = useState('')
  const [trial, setTrial] = useState<(Trial & { ok: true }) | null>(null)
  async function run(body: object) {
    setRunning(true)
    setError('')
    try {
      const answer = await apiRequest<Trial>('/api/plugins/try', {
        body,
        fallback: TRY_FAILED,
      })
      if (answer.ok) setTrial(answer)
      else onProblems(answer.problems)
    } catch (failure) {
      setError(errorWords(failure, TRY_FAILED))
    }
    setRunning(false)
  }
  return { running, error, trial, run }
}

/** The choice made, while the plugin still has it, or its first. */
function pickWhen(
  choices: Array<{ value: When }>,
  chosen: When | null
): When | null {
  if (chosen && choices.some((choice) => choice.value === chosen)) return chosen
  return choices[0]?.value ?? null
}

/** The trial request for a choice: a sample upload, or one of your files. */
function trialFor(when: When, sample: Sample, fileId: string | null) {
  if (when === 'onUpload')
    return { trigger: 'upload', sample: sampleUpload(sample) }
  if (when === 'onFileReady') return { trigger: 'fileReady', fileId }
  return { trigger: 'action', action: when.slice('action:'.length), fileId }
}

/** Settings Try it asks for. Secrets use a stand-in, so it skips them. */
function trialRows(settings: Record<string, SettingRow['field']>) {
  return Object.entries(settings)
    .filter(([, field]) => field.type !== 'secret')
    .map(([name, field]): SettingRow => ({
      name,
      field,
      value: 'default' in field ? (field.default ?? null) : null,
    }))
}

function TryIt({
  idPrefix: id,
  source,
  hooks,
  actions,
  settings,
  ready,
  off,
  onProblems,
}: {
  idPrefix: string
  source: string
  hooks: PluginHook[]
  actions: ActionEntry[]
  settings: Record<string, SettingRow['field']>
  ready: boolean
  off: boolean
  onProblems: (problems: PluginProblem[]) => void
}) {
  const [chosen, setChosen] = useState<When | null>(null)
  const choices = whenChoices(hooks, actions)
  const hook = pickWhen(choices, chosen)
  const [sample, setSample] = useState<Sample>({
    name: 'photo.png',
    type: 'image/png',
    size: '1',
  })
  const files = useFileChoices(
    actions.find((action) => hook === `action:${action.key}`)
  )
  const [draft, setDraft] = useState<SettingsDraft>({})
  const rows = trialRows(settings)
  const values = { ...draftFor(rows), ...draft }
  const { running, error, trial, run } = useTrial(onProblems)
  const blocked =
    off || running || !ready || (hook !== 'onUpload' && !files.fileId)

  function submit() {
    if (!hook || blocked) return
    void run({
      source,
      ...trialFor(hook, sample, files.fileId),
      settings: valuesFor(rows, values),
    })
  }

  return (
    <section className={pagePanelClassName} aria-labelledby={`${id}-try`}>
      {/* On phones, the tab already says so. */}
      <h2
        id={`${id}-try`}
        className="sr-only text-base font-semibold lg:not-sr-only"
      >
        Try it
      </h2>
      {!hook ? (
        <p className="text-sm text-muted-foreground lg:mt-2">
          Fix the plugin’s problems to try it.
        </p>
      ) : (
        // react-doctor-disable-next-line react-doctor/no-prevent-default -- a client simulation through the API; Ctrl+Enter in the editor submits it too
        <form
          id={`${id}-try-form`}
          className="space-y-5 lg:mt-4"
          onSubmit={(event) => {
            event.preventDefault()
            submit()
          }}
        >
          <WhenField
            id={id}
            choices={choices}
            value={hook}
            onChange={setChosen}
          />
          {hook === 'onUpload' ? (
            <SampleFields id={id} sample={sample} onChange={setSample} />
          ) : (
            <FilePicker id={`${id}-file`} choices={files} />
          )}
          <TrialSettings
            id={id}
            rows={rows}
            values={values}
            secrets={Object.values(settings).some(
              (field) => field.type === 'secret'
            )}
            onChange={(name, value) =>
              setDraft((current) => ({ ...current, [name]: value }))
            }
          />
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-xs text-muted-foreground">
              {off
                ? 'Plugins are off on this server, so nothing runs.'
                : 'Nothing is changed or sent.'}
            </p>
            <Button type="submit" variant="outline" disabled={blocked}>
              {running ? <Loader2 className="animate-spin" /> : <Play />}
              Try it
            </Button>
          </div>
          {(error || files.error) && (
            <p role="alert" className="text-sm text-destructive">
              {error || files.error}
            </p>
          )}
        </form>
      )}
      {trial && <TrialResult trial={trial} />}
    </section>
  )
}

/** What the trial runs: a choice for a plugin with more than one hook or action. */
function WhenField({
  id,
  choices,
  value,
  onChange,
}: {
  id: string
  choices: Array<{ value: When; words: string }>
  value: When
  onChange: (value: When) => void
}) {
  if (choices.length === 1)
    return <p className="text-sm text-muted-foreground">{choices[0].words}</p>
  return (
    <div className="space-y-2">
      <Label htmlFor={`${id}-when`}>When</Label>
      <NativeSelect
        id={`${id}-when`}
        value={value}
        onChange={(event) => onChange(event.target.value as When)}
      >
        {choices.map((choice) => (
          <option key={choice.value} value={choice.value}>
            {choice.words}
          </option>
        ))}
      </NativeSelect>
    </div>
  )
}

function TrialSettings({
  id,
  rows,
  values,
  secrets,
  onChange,
}: {
  id: string
  rows: SettingRow[]
  values: SettingsDraft
  /** The plugin has secret settings, which Try it doesn't ask for. */
  secrets: boolean
  onChange: (name: string, value: string | boolean) => void
}) {
  return (
    <>
      {rows.length > 0 && (
        <fieldset className="space-y-4">
          <legend className="mb-3 text-sm font-medium">Settings</legend>
          <SettingsFields
            rows={rows}
            draft={values}
            onChange={onChange}
            idPrefix={`${id}-setting`}
          />
        </fieldset>
      )}
      {secrets && (
        <p className="text-xs text-muted-foreground">
          Secret settings use a stand-in.
        </p>
      )}
    </>
  )
}

/** The sample upload as typed: a name, a type and a size in MB. */
interface Sample {
  name: string
  type: string
  size: string
}

function sampleUpload(sample: Sample) {
  return {
    name: sample.name.trim() || 'photo.png',
    type: sample.type.trim() || 'application/octet-stream',
    size: Math.max(0, Math.round((Number(sample.size) || 0) * 1024 * 1024)),
  }
}

function SampleFields({
  id,
  sample,
  onChange,
}: {
  id: string
  sample: Sample
  onChange: (sample: Sample) => void
}) {
  const set = (field: keyof Sample) => (event: { target: { value: string } }) =>
    onChange({ ...sample, [field]: event.target.value })
  return (
    <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_5rem] lg:grid-cols-1">
      <div className="space-y-2">
        <Label htmlFor={`${id}-name`}>Name</Label>
        <Input
          id={`${id}-name`}
          value={sample.name}
          onChange={set('name')}
          spellCheck={false}
        />
      </div>
      <div className="grid grid-cols-[minmax(0,1fr)_5rem] gap-3 sm:contents lg:grid">
        <div className="space-y-2">
          <Label htmlFor={`${id}-type`}>Type</Label>
          <Input
            id={`${id}-type`}
            value={sample.type}
            onChange={set('type')}
            spellCheck={false}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor={`${id}-size`}>MB</Label>
          <Input
            id={`${id}-size`}
            value={sample.size}
            onChange={set('size')}
            inputMode="decimal"
          />
        </div>
      </div>
    </div>
  )
}

function FilePicker({
  id,
  choices,
}: {
  id: string
  choices: ReturnType<typeof useFileChoices>
}) {
  const { files, fileId, choose, load, none } = choices
  // The list loads when the picker first shows.
  const opened = useRef(false)
  useEffect(() => {
    if (opened.current) return
    opened.current = true
    void load()
  }, [load])
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>Your file</Label>
      {files && files.length === 0 ? (
        <p className="text-sm text-muted-foreground">{none}</p>
      ) : (
        <NativeSelect
          id={id}
          value={fileId}
          onChange={(event) => choose(event.target.value)}
          disabled={!files}
        >
          {!files && <option value="">Loading…</option>}
          {files?.map((file) => (
            <option key={file.id} value={file.id}>
              {file.name}
            </option>
          ))}
        </NativeSelect>
      )}
    </div>
  )
}

const ENDINGS: Record<TrialRun['ending'], string> = {
  done: 'Done',
  refused: 'Refused',
  retry: 'Would be tried again later',
  failed: 'Failed',
}

/** What an action handed back, as the person who picked it would get it. */
function ActionAnswer({ result }: { result: ActionResult | null }) {
  if (!result)
    return <p className="mt-1 text-muted-foreground">Hands back nothing</p>
  if ('toast' in result)
    return (
      <p className="mt-1 break-words text-muted-foreground">
        Would show “{result.toast}”
      </p>
    )
  return (
    <>
      <p className="mt-1 text-muted-foreground">Would copy</p>
      <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-all rounded-md bg-muted/50 p-2 font-mono text-[11.5px] leading-relaxed">
        {result.copy}
      </pre>
    </>
  )
}

/** What the run would do: hand something back, or change the file. */
function TrialEffect({ run }: { run: TrialRun }) {
  if (run.trigger === 'action')
    return run.ending === 'done' ? (
      <ActionAnswer result={run.result ?? null} />
    ) : null
  if (run.ending === 'refused' || run.ending === 'failed') return null
  return (
    <p className="mt-1 text-muted-foreground">
      {Object.keys(run.changes).length > 0
        ? `Would be ${lowerFirst(describeChanges(run.changes))}`
        : 'No change'}
    </p>
  )
}

function TrialResult({ trial }: { trial: Trial & { ok: true } }) {
  const { run, tests } = trial
  return (
    <div className="mt-6 space-y-4 border-t border-border/60 pt-5 text-sm">
      <div aria-live="polite">
        <p
          className={cn(
            'font-medium',
            run.ending === 'failed' && 'text-destructive'
          )}
        >
          {run.ending === 'refused'
            ? `Would refuse it: ${run.refused}`
            : ENDINGS[run.ending]}
          <span className="font-normal text-muted-foreground">
            {' '}
            · {run.durationMs} ms
          </span>
        </p>
        {run.error && (
          <p className="mt-1 break-words text-destructive">
            {run.error.line
              ? `Line ${run.error.line}: ${run.error.message}`
              : run.error.message}
          </p>
        )}
        <TrialEffect run={run} />
      </div>
      {run.requests.length > 0 && (
        <div>
          <h3 className="text-xs font-medium text-muted-foreground">
            Requests it would send
          </h3>
          <ul className="mt-2 space-y-2">
            {run.requests.map((request, index) => (
              // react-doctor-disable-next-line react-doctor/no-array-index-as-key -- requests are listed in the order sent and can repeat
              <li key={index} className="min-w-0">
                <p className="break-all font-mono text-xs">
                  {request.method} {request.host}
                  {request.path}
                </p>
                {request.body && (
                  <pre className="mt-1 max-h-40 overflow-auto rounded-md bg-muted/50 p-2 font-mono text-[11.5px] leading-relaxed">
                    {request.body}
                  </pre>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
      {run.logs.length > 0 && (
        <div>
          <h3 className="text-xs font-medium text-muted-foreground">Log</h3>
          <pre className="mt-2 max-h-48 overflow-auto rounded-md bg-muted/50 p-2 font-mono text-[11.5px] leading-relaxed">
            {run.logs.join('\n')}
          </pre>
        </div>
      )}
      {tests.results.length + tests.notRun > 0 && (
        <div>
          <h3
            className={cn(
              'text-xs font-medium',
              tests.failed ? 'text-destructive' : 'text-muted-foreground'
            )}
          >
            {testWords(tests)}
          </h3>
          {tests.failed > 0 && (
            <ul className="mt-2 space-y-2">
              {tests.results
                .filter((test) => !test.pass)
                .map((test, index) => (
                  // react-doctor-disable-next-line react-doctor/no-array-index-as-key -- test names can repeat
                  <li key={index} className="break-words text-xs">
                    <span className="font-medium">{test.name}</span>
                    <span className="block text-destructive">
                      Got: {test.got}
                    </span>
                  </li>
                ))}
            </ul>
          )}
        </div>
      )}
    </div>
  )
}

const lowerFirst = (text: string) => text[0].toLowerCase() + text.slice(1)

/** "Tests: all 3 passed", or what failed and what the time limit left out. */
const testWords = (report: TestReport) => `Tests: ${testOutcome(report)}`
