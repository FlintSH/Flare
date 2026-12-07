'use client'

/**
 * Pieces the Plugins page and the review screen share: what a plugin can
 * do, its settings, its author's tests and its source.
 */
import { type ReactNode, useState } from 'react'

import {
  Ban,
  Check,
  Circle,
  Database,
  Eye,
  FileCheck,
  Loader2,
  MousePointerClick,
  Play,
  Send,
  ShieldCheck,
  Upload,
  Users,
  X,
} from 'lucide-react'

import { pagePanelClassName } from '@/components/layout/page-header'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { NativeSelect } from '@/components/ui/native-select'
import { Switch } from '@/components/ui/switch'

import type { SourceDiff } from '@/lib/plugins/diff'
import type { PowerBlock } from '@/lib/plugins/policy'
import type { CaseResult, CaseView } from '@/lib/plugins/results'
import type { TestReport } from '@/lib/plugins/tests'
import { cn } from '@/lib/utils'

import type { SettingRow, SettingsDraft } from './settings-draft'
import { testOutcome } from './test-words'

/**
 * Who it runs for, then each trigger with what it sees and can do there,
 * in the words the host enforces (`lib/plugins/policy.ts`).
 */
/** Marks what an update adds. */
export function NewMark() {
  return (
    <span className="ml-2 inline-flex items-center rounded-full border border-warning/40 bg-warning/10 px-1.5 py-px align-[1px] text-[10px] font-medium leading-none text-warning">
      New
    </span>
  )
}

export function PluginPowers({
  runsFor,
  powers,
  notes = {},
}: {
  /** Who it runs for, in words, or the review's Runs for choice. */
  runsFor: ReactNode
  /** With what an update adds marked, on the review. */
  powers: Array<PowerBlock & { fresh?: boolean; freshLines?: string[] }>
  /** A line under a trigger's block, such as what an update clears. */
  notes?: Partial<Record<PowerBlock['trigger'], string>>
}) {
  return (
    <div className="space-y-5">
      <p className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
        <Users className="h-3.5 w-3.5" aria-hidden="true" />
        {runsFor}
      </p>
      {powers.map((block) => {
        const Trigger =
          block.trigger === 'onUpload'
            ? Upload
            : block.trigger === 'onFileReady'
              ? FileCheck
              : MousePointerClick
        return (
          <div key={block.trigger} className="space-y-2.5">
            <h3 className="flex items-start gap-2.5 text-sm font-medium leading-snug">
              <Trigger className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>
                {block.title}
                {block.fresh && <NewMark />}
              </span>
            </h3>
            <ul className="ml-2 space-y-2 border-l border-border/70 pl-4">
              {block.lines.map((line, index) => {
                const Icon =
                  index === 0
                    ? Eye
                    : line.startsWith('Can refuse')
                      ? Ban
                      : line.startsWith('Can send')
                        ? Send
                        : line.startsWith('Keeps')
                          ? Database
                          : ShieldCheck
                return (
                  <li key={line} className="flex gap-2.5 text-sm leading-snug">
                    <Icon
                      className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground"
                      aria-hidden="true"
                    />
                    <span className="text-muted-foreground">
                      {line}
                      {block.freshLines?.includes(line) && <NewMark />}
                    </span>
                  </li>
                )
              })}
            </ul>
            {notes[block.trigger] && (
              <p className="ml-6 text-xs text-warning">
                {notes[block.trigger]}
              </p>
            )}
          </div>
        )
      })}
    </div>
  )
}

export function SettingsFields({
  rows,
  draft,
  onChange,
  idPrefix,
  disabled = false,
}: {
  rows: SettingRow[]
  draft: SettingsDraft
  onChange: (name: string, value: string | boolean) => void
  idPrefix: string
  disabled?: boolean
}) {
  return (
    <div className="space-y-5">
      {rows.map(({ name, field, value: saved }) => {
        const id = `${idPrefix}-${name}`
        const help = field.help && (
          <p id={`${id}-help`} className="text-xs text-muted-foreground">
            {field.help}
          </p>
        )
        const described = field.help ? `${id}-help` : undefined
        const label = (
          <Label htmlFor={id}>
            {field.label}
            {field.required && (
              <span className="text-muted-foreground"> (required)</span>
            )}
          </Label>
        )
        if (field.type === 'boolean')
          return (
            <div key={name} className="flex items-start justify-between gap-5">
              <div className="min-w-0 space-y-1">
                {label}
                {help}
              </div>
              <Switch
                id={id}
                checked={draft[name] === true}
                onCheckedChange={(checked) => onChange(name, checked)}
                aria-describedby={described}
                disabled={disabled}
              />
            </div>
          )
        const value = String(draft[name] ?? '')
        return (
          <div key={name} className="space-y-2">
            {label}
            {field.type === 'select' ? (
              <NativeSelect
                id={id}
                value={value}
                onChange={(event) => onChange(name, event.target.value)}
                aria-describedby={described}
                disabled={disabled}
              >
                {!field.options.includes(value) && <option value="" />}
                {field.options.map((option) => (
                  <option key={option} value={option}>
                    {option}
                  </option>
                ))}
              </NativeSelect>
            ) : (
              <Input
                id={id}
                value={value}
                onChange={(event) => onChange(name, event.target.value)}
                inputMode={field.type === 'number' ? 'decimal' : undefined}
                // A secret is typed, never shown: a saved one stays put
                // until someone types a new one.
                type={field.type === 'secret' ? 'password' : undefined}
                autoComplete={field.type === 'secret' ? 'off' : undefined}
                spellCheck={field.type === 'secret' ? false : undefined}
                placeholder={
                  field.type === 'text'
                    ? field.placeholder
                    : field.type === 'secret'
                      ? saved === true
                        ? 'Saved'
                        : 'https://'
                      : undefined
                }
                aria-describedby={described}
                disabled={disabled}
              />
            )}
            {field.type === 'list' && !field.help && (
              <p className="text-xs text-muted-foreground">
                Separate them with commas.
              </p>
            )}
            {help}
          </div>
        )
      })}
    </div>
  )
}

/** Read-only code with line numbers. */
export function CodeBlock({
  code,
  className,
}: {
  code: string
  className?: string
}) {
  const lines = code.replace(/\n$/, '').split('\n')
  return (
    <pre
      className={cn(
        'max-h-[28rem] overflow-auto py-3 font-mono text-[12.5px] leading-relaxed',
        className
      )}
    >
      <code>
        {lines.map((line, index) => (
          // react-doctor-disable-next-line react-doctor/no-array-index-as-key -- a line's number is its identity
          <span key={index} className="flex px-4 sm:px-6">
            <span
              aria-hidden="true"
              className="mr-4 w-6 shrink-0 select-none text-right text-muted-foreground/60"
            >
              {index + 1}
            </span>
            <span className="whitespace-pre">{line || ' '}</span>
          </span>
        ))}
      </code>
    </pre>
  )
}

/** An update's changes to the source, as unified hunks. */
export function DiffBlock({ diff }: { diff: SourceDiff }) {
  return (
    <div className="max-h-[32rem] overflow-auto py-3 font-mono text-[12.5px] leading-relaxed">
      {diff.hunks.map((hunk) => (
        <div key={`${hunk.oldStart}-${hunk.newStart}`}>
          <div className="whitespace-pre px-4 text-primary/80 sm:px-6">
            @@ -{hunk.oldStart},{hunk.oldLines} +{hunk.newStart},{hunk.newLines}{' '}
            @@
          </div>
          {hunk.lines.map((line, index) => (
            <div
              // react-doctor-disable-next-line react-doctor/no-array-index-as-key -- a line's place in its hunk is its identity
              key={index}
              className={cn(
                'flex whitespace-pre px-4 sm:px-6',
                line.kind === 'added' && 'bg-success/10',
                line.kind === 'removed' && 'bg-danger/10'
              )}
            >
              <span
                className={cn(
                  'mr-3 w-3 shrink-0 select-none',
                  line.kind === 'added' && 'text-success',
                  line.kind === 'removed' && 'text-danger'
                )}
              >
                {line.kind === 'added'
                  ? '+'
                  : line.kind === 'removed'
                    ? '-'
                    : ' '}
                <span className="sr-only">
                  {line.kind === 'added'
                    ? 'Added: '
                    : line.kind === 'removed'
                      ? 'Removed: '
                      : ''}
                </span>
              </span>
              <span>{line.text || ' '}</span>
            </div>
          ))}
        </div>
      ))}
    </div>
  )
}

function CaseMark({ result }: { result: CaseResult | undefined }) {
  if (!result)
    return (
      <Circle
        className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground"
        aria-label="Not run"
      />
    )
  return result.pass ? (
    <Check
      className="mt-0.5 h-4 w-4 shrink-0 text-success"
      aria-label="Passed"
    />
  ) : (
    <X className="mt-0.5 h-4 w-4 shrink-0 text-danger" aria-label="Failed" />
  )
}

const upperFirst = (text: string) => text[0].toUpperCase() + text.slice(1)

/** One test: its name, what it tries and expects, and what it got instead. */
function CaseRow({
  test,
  result,
}: {
  test: CaseView
  result: TestReport['results'][number] | undefined
}) {
  return (
    <li className="flex gap-3 py-3 text-sm">
      <CaseMark result={result} />
      <span className="min-w-0 flex-1">
        <span className="block">{test.name}</span>
        <span className="mt-0.5 block break-words text-xs text-muted-foreground">
          {test.input === test.name
            ? test.expected
            : `${test.input} → ${test.expected}`}
        </span>
        {result && !result.pass && (
          <span className="mt-1 block break-words text-xs text-destructive">
            Got: {result.got}
          </span>
        )}
      </span>
    </li>
  )
}

/** The line under Tests: how they went, or why nothing ran. */
function testsStatus(
  report: TestReport | null,
  saved: TestReport | null,
  off: boolean
) {
  if (off) return 'Plugins are off on this server, so tests can’t run.'
  if (!report) return 'Runs as a simulation. Nothing is changed.'
  const when = report === saved ? ' when it was saved' : ''
  return `${upperFirst(testOutcome(report))}${when}`
}

/**
 * The tests a plugin's author wrote. Opening a review runs nothing; Run
 * tests runs them as a simulation, which changes nothing. A draft's start
 * with Flare's run from when it was saved.
 */
export function AuthorTests({
  cases,
  run,
  off = false,
  saved = null,
}: {
  cases: CaseView[]
  run: () => Promise<TestReport>
  /** `FLARE_PLUGINS=off`: nothing runs, tests included. */
  off?: boolean
  /** A draft's tests as Flare ran them when it was saved. */
  saved?: TestReport | null
}) {
  const [report, setReport] = useState<TestReport | null>(saved)
  const [running, setRunning] = useState(false)
  const [error, setError] = useState('')
  async function start() {
    setRunning(true)
    setError('')
    try {
      setReport(await run())
    } catch (failure) {
      setError(
        failure instanceof Error ? failure.message : 'Could not run the tests.'
      )
    }
    setRunning(false)
  }
  const status = cases.length
    ? testsStatus(report, saved, off)
    : 'Its author didn’t include any.'
  return (
    <section className={pagePanelClassName} aria-labelledby="plugin-tests">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 id="plugin-tests" className="text-base font-semibold">
            Tests
          </h2>
          <p
            className={cn(
              'mt-1 text-xs',
              report?.failed || report?.notRun
                ? 'text-destructive'
                : 'text-muted-foreground'
            )}
            aria-live="polite"
          >
            {status}
          </p>
        </div>
        {cases.length > 0 && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={start}
            disabled={running || off}
          >
            {running ? <Loader2 className="animate-spin" /> : <Play />}
            {report ? 'Run again' : 'Run tests'}
          </Button>
        )}
      </div>
      {error && (
        <p role="alert" className="mt-3 text-sm text-destructive">
          {error}
        </p>
      )}
      {cases.length > 0 && (
        <ul className="mt-4 divide-y divide-border/60 border-t border-border/60">
          {cases.map((test, index) => (
            // react-doctor-disable-next-line react-doctor/no-array-index-as-key -- cases are fixed and can share a name
            <CaseRow key={index} test={test} result={report?.results[index]} />
          ))}
        </ul>
      )}
      {report && report.notRun > 0 && (
        <p className="mt-3 text-xs text-muted-foreground">
          {report.notRun} not run: the tests reached their time limit.
        </p>
      )}
    </section>
  )
}
