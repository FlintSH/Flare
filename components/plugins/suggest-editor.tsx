'use client'

import { useEffect, useId, useRef, useState } from 'react'

import Link from 'next/link'
import { useRouter } from 'next/navigation'

import type { EditorView } from '@uiw/react-codemirror'
import { ChevronLeft, Loader2 } from 'lucide-react'

import { Button } from '@/components/ui/button'

import { apiRequest } from '@/lib/client/request'
import type { SavedDraft } from '@/lib/plugins/drafts'
import { MY_PLUGINS_PAGE, type Replaces } from '@/lib/plugins/paths'

import { useToast } from '@/hooks/use-toast'

import { CodePanel } from './plugin-editor'
import {
  NO_PROBLEMS,
  STARTER,
  checkWords,
  errorWords,
  moveTo,
  setProblems,
} from './source-check'
import { useLeaveWarning } from './use-leave-warning'
import { useSourceCheck } from './use-source-check'

const SEND_FAILED = 'Could not send the plugin.'

/**
 * Suggest a plugin, from Profile: the plugin editor for someone who can't
 * install plugins. Flare checks the code as it's typed but never runs it;
 * Send for review saves it for administrators, who run its tests.
 */
export function SuggestEditor({
  draft,
  reference,
}: {
  /** One of your suggestions, to change before an administrator sees it. */
  draft: (Replaces & { source: string }) | null
  /** The handbook's plugin reference for this version of Flare. */
  reference: string
}) {
  const id = useId()
  const router = useRouter()
  const { toast } = useToast()
  const opened = draft?.source ?? STARTER
  const [source, setSource] = useState(opened)
  const [sending, setSending] = useState(false)
  const { checked, setChecked, checkError } = useSourceCheck(source, null)
  const view = useRef<EditorView | null>(null)
  useLeaveWarning(!sending && source !== opened)

  const result = checked?.result
  const problems = result && !result.ok ? result.problems : NO_PROBLEMS
  const current = checked?.source === source

  useEffect(() => {
    view.current?.dispatch({ effects: setProblems.of(problems) })
  }, [problems])

  async function send() {
    setSending(true)
    try {
      const saved = await apiRequest<SavedDraft>('/api/plugins/drafts', {
        body: {
          source,
          ...(draft && {
            replaces: { id: draft.id, sourceHash: draft.sourceHash },
          }),
        },
        fallback: SEND_FAILED,
      })
      if (saved.ok) {
        toast({
          title: 'Sent for review',
          description: 'Administrators see it under Waiting for review.',
        })
        router.push(MY_PLUGINS_PAGE)
        return
      }
      setChecked({ source, result: { ok: false, problems: saved.problems } })
    } catch (failure) {
      toast({
        variant: 'destructive',
        title: 'Not sent',
        description: errorWords(failure, SEND_FAILED),
      })
    }
    setSending(false)
  }

  let status = 'Not sent'
  if (draft)
    status =
      source === draft.source
        ? 'Waiting for review'
        : 'Changed since you sent it · Not sent'

  return (
    <div className="mx-auto max-w-5xl space-y-5">
      <Link
        href={MY_PLUGINS_PAGE}
        className="-ml-1 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
      >
        <ChevronLeft className="h-4 w-4" aria-hidden="true" />
        Profile
      </Link>
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold tracking-tight">
            Suggest a plugin
          </h1>
          <p className="mt-1 text-xs text-muted-foreground">{status}</p>
        </div>
        <Button
          onClick={send}
          disabled={
            sending ||
            !current ||
            problems.length > 0 ||
            source === draft?.source
          }
        >
          {sending && <Loader2 className="animate-spin" />}
          Send for review
        </Button>
      </header>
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
        hint={
          <a
            href={`${reference}#write-plugins-on-your-machine`}
            target="_blank"
            rel="noreferrer"
            className="underline-offset-4 hover:underline"
          >
            Test it on your computer
          </a>
        }
        onJump={(line) => moveTo(view.current, line)}
      />
    </div>
  )
}
