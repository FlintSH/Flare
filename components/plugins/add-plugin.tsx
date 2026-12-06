/**
 * Add plugin: from a link, a file, the editor or one that comes with Flare.
 * Every way ends at the same review, and nothing is installed or run until
 * the admin presses Install there. The dialog on Admin › Plugins and the
 * Add plugin page share the form; the page also opens a README's deep link
 * (`#from=<link>`), filling the link in without fetching it.
 */
import { useId, useRef, useState } from 'react'

import Link from 'next/link'
import { useRouter } from 'next/navigation'

import { FileUp, Loader2, PenLine } from 'lucide-react'

import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

import { RefusedRequest, apiRequest } from '@/lib/client/request'
import type { Inspected } from '@/lib/plugins/install'
import type { PluginProblem } from '@/lib/plugins/manifest'
import type { ExampleSummary } from '@/lib/plugins/service'
import { cn } from '@/lib/utils'

import {
  INSTALL_PAGE as INSTALL,
  NEW_PLUGIN,
  handOff,
  pluginPage,
} from './handoff'
import { PluginIcon } from './plugin-icon'
import { problemWords } from './problem-words'
import type { ReviewRequest } from './review-plugin'

const MAX_FILE = 1024 * 1024

export type Read =
  | { kind: 'review'; review: Inspected & { ok: true }; request: ReviewRequest }
  | {
      kind: 'problems'
      problems: PluginProblem[]
      source?: string
      name?: string
    }

/** Reads a plugin through the inspect route, without installing or running it. */
async function inspect(request: Exclude<ReviewRequest, { latest: true }>) {
  const read = await apiRequest<Inspected>('/api/plugins/inspect', {
    body: request,
    fallback: 'Could not read this plugin.',
  })
  return read
}

export function AddPluginForm({
  examples,
  link: startLink = '',
  onRead,
  onNavigate,
}: {
  examples: ExampleSummary[]
  link?: string
  onRead: (read: Read & { kind: 'review' }) => void
  onNavigate?: () => void
}) {
  const router = useRouter()
  const id = useId()
  const fileInput = useRef<HTMLInputElement>(null)
  const [link, setLink] = useState(startLink)
  const [busy, setBusy] = useState<'link' | 'file' | null>(null)
  const [linkError, setLinkError] = useState('')
  const [fileError, setFileError] = useState('')
  const [problems, setProblems] = useState<
    (Read & { kind: 'problems' }) | null
  >(null)
  const [dragging, setDragging] = useState(false)

  async function read(request: Exclude<ReviewRequest, { latest: true }>) {
    const kind = 'link' in request ? 'link' : 'file'
    setBusy(kind)
    setLinkError('')
    setFileError('')
    setProblems(null)
    try {
      const answer = await inspect(request)
      if (answer.ok) {
        onRead({ kind: 'review', review: answer, request })
        return
      }
      setProblems({
        kind: 'problems',
        problems: answer.problems,
        ...('source' in request && {
          source: request.source,
          name: request.name,
        }),
      })
    } catch (failure) {
      const words =
        failure instanceof Error
          ? failure.message
          : 'Could not read this plugin.'
      if (kind === 'link' && failure instanceof RefusedRequest)
        setLinkError(words)
      else setFileError(words)
    }
    setBusy(null)
  }

  async function choose(file: File | undefined) {
    if (!file) return
    if (file.size > MAX_FILE) {
      setFileError('This file is larger than 1 MB.')
      return
    }
    let source: string
    try {
      source = await file.text()
    } catch {
      setFileError('Flare couldn’t read this file.')
      return
    }
    await read({ source, from: 'file', name: file.name })
  }

  function openInEditor() {
    if (!problems?.source) return
    handOff(NEW_PLUGIN, {
      kind: 'source',
      source: problems.source,
      ...(problems.name && { name: problems.name }),
    })
    onNavigate?.()
    router.push(NEW_PLUGIN)
  }

  return (
    <div
      className="space-y-6"
      onDragOver={(event) => {
        if (!event.dataTransfer.types.includes('Files')) return
        event.preventDefault()
        setDragging(true)
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null))
          setDragging(false)
      }}
      onDrop={(event) => {
        event.preventDefault()
        setDragging(false)
        void choose(event.dataTransfer.files[0])
      }}
    >
      <form
        className="space-y-2"
        onSubmit={(event) => {
          event.preventDefault()
          if (link.trim()) void read({ link: link.trim() })
        }}
      >
        <Label htmlFor={`${id}-link`}>Link</Label>
        <div className="flex flex-col gap-2 sm:flex-row">
          <Input
            id={`${id}-link`}
            type="url"
            inputMode="url"
            value={link}
            onChange={(event) => setLink(event.target.value)}
            placeholder="https://…/plugin.js"
            aria-invalid={linkError ? true : undefined}
            aria-describedby={linkError ? `${id}-link-error` : undefined}
            autoComplete="off"
            spellCheck={false}
            className="min-w-0 flex-1"
          />
          <Button type="submit" disabled={!link.trim() || busy !== null}>
            {busy === 'link' && <Loader2 className="animate-spin" />}
            Review plugin
          </Button>
        </div>
        {linkError && (
          <p id={`${id}-link-error`} className="text-sm text-destructive">
            {linkError}
          </p>
        )}
      </form>

      <div
        className={cn(
          'space-y-3 rounded-xl border border-dashed border-border/80 p-4 transition-colors',
          dragging && 'border-primary bg-primary/5'
        )}
      >
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            onClick={() => fileInput.current?.click()}
            disabled={busy !== null}
          >
            {busy === 'file' ? (
              <Loader2 className="animate-spin" />
            ) : (
              <FileUp className="h-4 w-4" />
            )}
            Choose a file
          </Button>
          <Button variant="outline" asChild>
            <Link href={NEW_PLUGIN} onClick={onNavigate}>
              <PenLine className="h-4 w-4" />
              Write one
            </Link>
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">
          Or drop a .js or .ts file here. Up to 1 MB.
        </p>
        <input
          ref={fileInput}
          type="file"
          accept=".js,.mjs,.ts,.mts,text/javascript,text/typescript"
          className="sr-only"
          tabIndex={-1}
          aria-hidden="true"
          onChange={(event) => {
            const file = event.target.files?.[0]
            event.target.value = ''
            void choose(file)
          }}
        />
      </div>
      {fileError && (
        <p role="alert" className="-mt-3 text-sm text-destructive">
          {fileError}
        </p>
      )}

      {problems && (
        <Alert variant="destructive" role="alert">
          <AlertDescription className="space-y-2">
            <p className="font-medium">This plugin has problems</p>
            <ul className="list-disc space-y-1 pl-5">
              {problems.problems.slice(0, 8).map((problem, index) => (
                // react-doctor-disable-next-line react-doctor/no-array-index-as-key -- one read's problems, shown together and never reordered
                <li key={index}>{problemWords(problem)}</li>
              ))}
            </ul>
            {problems.source !== undefined && (
              <Button size="sm" variant="outline" onClick={openInEditor}>
                Open in editor
              </Button>
            )}
          </AlertDescription>
        </Alert>
      )}

      {examples.length > 0 && (
        <section aria-labelledby={`${id}-examples`} className="space-y-2">
          <h3
            id={`${id}-examples`}
            className="text-xs font-medium text-muted-foreground"
          >
            Comes with Flare
          </h3>
          <ul className="space-y-2">
            {examples.map((example) => (
              <li key={example.key}>
                <ExampleLink example={example} onNavigate={onNavigate} />
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  )
}

export function ExampleLink({
  example,
  onNavigate,
}: {
  example: ExampleSummary
  onNavigate?: () => void
}) {
  const installed = example.installedId !== null
  return (
    <Link
      href={
        example.installedId !== null
          ? pluginPage(example.installedId)
          : `${INSTALL}?example=${example.key}`
      }
      onClick={onNavigate}
      className="group flex h-full items-start gap-3 rounded-xl border border-border/70 p-4 transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <PluginIcon name={example.icon} size="sm" />
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium">{example.name}</span>
        {example.description && (
          <span className="mt-1 block text-xs leading-relaxed text-muted-foreground">
            {example.description}
          </span>
        )}
      </span>
      <span className="shrink-0 self-center text-xs font-medium text-muted-foreground group-hover:text-foreground">
        {installed ? 'Installed' : 'Review'}
      </span>
    </Link>
  )
}

/** The dialog on Admin › Plugins. A review opens on the Add plugin page. */
export function AddPluginDialog({
  open,
  onOpenChange,
  examples,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  examples: ExampleSummary[]
}) {
  const router = useRouter()
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Add plugin</DialogTitle>
        </DialogHeader>
        <AddPluginForm
          examples={examples}
          onNavigate={() => onOpenChange(false)}
          onRead={(read) => {
            handOff(INSTALL, {
              kind: 'review',
              review: read.review.review,
              request: read.request,
            })
            onOpenChange(false)
            router.push(INSTALL)
          }}
        />
      </DialogContent>
    </Dialog>
  )
}
