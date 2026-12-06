'use client'

import { useRef, useState } from 'react'

import { Download, Lock, Upload } from 'lucide-react'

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
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'

import { apiRequest } from '@/lib/client/request'
import { PORTABLE_LABELS } from '@/lib/config/portable'
import type {
  SettingsImportChange,
  SettingsImportResult,
} from '@/lib/config/settings-file'

import { useToast } from '@/hooks/use-toast'

const WORDS: Record<string, string> = {
  PUBLIC: 'Public',
  PRIVATE: 'Private',
  DISABLED: 'Never',
  HOUR: 'One hour',
  DAY: 'One day',
  WEEK: 'One week',
  MONTH: 'One month',
  DELETE: 'Delete file',
  SET_PRIVATE: 'Set to private',
  signIn: 'Sign-in page',
  welcome: 'Welcome page',
}

/** A setting's value in a few words. */
function describe(path: SettingsImportChange['path'], value: unknown): string {
  if (typeof value === 'boolean')
    return path.endsWith('randomizeFileUrls')
      ? value
        ? 'Random'
        : 'Original name'
      : value
        ? 'On'
        : 'Off'
  if (value === null || value === undefined) return 'Not set'
  if (typeof value === 'object' && 'value' in value && 'unit' in value)
    return `${String(value.value)} ${String(value.unit)}`
  if (typeof value === 'string') {
    if (!value) return 'Empty'
    return WORDS[value] ?? value
  }
  return String(value)
}

/** A chosen file's JSON; a file that isn't JSON rejects, naming it. */
function readJsonFile(file: File): Promise<unknown> {
  return file
    .text()
    .then(JSON.parse, () => {
      throw new Error(`${file.name} couldn’t be read.`)
    })
    .catch((error: unknown) => {
      if (error instanceof SyntaxError)
        throw new Error(`${file.name} isn’t a JSON file.`)
      throw error
    })
}

/** Whether a change is to text too long to show on one line. */
const isLongText = ({ from, to }: SettingsImportChange) =>
  [from, to].some(
    (value) =>
      typeof value === 'string' && (value.length > 40 || value.includes('\n'))
  )

/** A text change in full: the saved text, then the file's. */
function TextChange({ from, to }: { from: unknown; to: unknown }) {
  return (
    <span className="mt-1 grid gap-1.5">
      {(
        [
          ['Now', from],
          ['After import', to],
        ] as const
      ).map(([label, text]) => (
        <span key={label} className="grid gap-0.5">
          <span className="text-xs text-muted-foreground">{label}</span>
          <span className="max-h-32 overflow-y-auto whitespace-pre-wrap rounded-md border bg-muted/30 px-2 py-1.5 text-muted-foreground [overflow-wrap:anywhere]">
            {typeof text === 'string' && text ? text : 'Empty'}
          </span>
        </span>
      ))}
    </span>
  )
}

type Pending = { document: unknown; changes: SettingsImportChange[] }

/**
 * Export the portable settings as JSON, or import a file of them after
 * seeing what it changes. For administrators only.
 */
export function SettingsFileCard({
  onImported,
}: {
  /** Called with what was saved, so the page shows it without a reload. */
  onImported: (changes: SettingsImportChange[]) => void
}) {
  const { toast } = useToast()
  const input = useRef<HTMLInputElement>(null)
  const [pending, setPending] = useState<Pending | null>(null)
  const [busy, setBusy] = useState(false)

  const send = (document: unknown, apply: boolean) =>
    apiRequest<SettingsImportResult>('/api/settings/file', {
      method: 'POST',
      body: { document, apply },
      fallback: 'The settings file wasn’t imported. Please try again.',
    })

  const choose = async (file: File) => {
    setBusy(true)
    try {
      const document = await readJsonFile(file)
      const { changes } = await send(document, false)
      if (!changes.length)
        toast({
          title: 'Nothing to import',
          description: 'This file matches the saved settings.',
        })
      else setPending({ document, changes })
    } catch (error) {
      toast({
        title: 'Couldn’t read the settings file',
        description:
          error instanceof Error ? error.message : 'Please try again.',
        variant: 'destructive',
      })
    }
    setBusy(false)
  }

  const apply = async () => {
    if (!pending) return
    setBusy(true)
    try {
      const { changes } = await send(pending.document, true)
      onImported(changes)
      toast({ title: 'Settings imported' })
      setPending(null)
    } catch (error) {
      toast({
        title: 'Couldn’t import settings',
        description:
          error instanceof Error ? error.message : 'Please try again.',
        variant: 'destructive',
      })
    }
    setBusy(false)
  }

  const held = pending?.changes.filter((change) => change.pinned) ?? []
  return (
    <Card id="settings-file" className="scroll-mt-28">
      <CardHeader>
        <CardTitle>Settings file</CardTitle>
        <CardDescription>
          Registration, features, the front door, instance pages, search, and
          Everyone’s limits and upload defaults, as JSON. Import it on another
          instance, or keep it in a config file.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-wrap gap-2">
        <Button variant="outline" asChild>
          <a href="/api/settings/file" download>
            <Download aria-hidden="true" />
            Export
          </a>
        </Button>
        <Button
          variant="outline"
          disabled={busy}
          onClick={() => input.current?.click()}
        >
          <Upload aria-hidden="true" />
          Import…
        </Button>
        <input
          ref={input}
          type="file"
          accept="application/json,.json"
          className="sr-only"
          tabIndex={-1}
          aria-hidden="true"
          onChange={(event) => {
            const file = event.target.files?.[0]
            event.target.value = ''
            if (file) void choose(file)
          }}
        />
      </CardContent>
      <AlertDialog
        open={pending !== null}
        onOpenChange={(open) => !open && !busy && setPending(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Import {pending?.changes.length}{' '}
              {pending?.changes.length === 1 ? 'change' : 'changes'}?
            </AlertDialogTitle>
            <AlertDialogDescription>
              Settings the file leaves out stay as they are.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <ul className="max-h-72 space-y-2 overflow-y-auto text-sm">
            {pending?.changes.map((change) => (
              <li key={change.path} className="flex flex-col">
                <span className="flex items-center gap-1.5 font-medium">
                  {change.pinned && (
                    <Lock
                      className="size-3.5"
                      aria-label="Set by config file"
                    />
                  )}
                  {PORTABLE_LABELS[change.path]}
                </span>
                {isLongText(change) ? (
                  <TextChange from={change.from} to={change.to} />
                ) : (
                  <span className="text-muted-foreground">
                    {describe(change.path, change.from)} →{' '}
                    {describe(change.path, change.to)}
                  </span>
                )}
              </li>
            ))}
          </ul>
          {held.length > 0 && (
            <p className="text-sm text-destructive">
              {held.length === 1 ? 'One of these is' : 'Some of these are'} set
              by the config file, so this can’t be imported. Change the file
              instead, or leave {held.length === 1 ? 'it' : 'them'} out.
            </p>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={busy || held.length > 0}
              onClick={(event) => {
                event.preventDefault()
                void apply()
              }}
            >
              Import
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  )
}
