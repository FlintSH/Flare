'use client'

import { useState } from 'react'

import Link from 'next/link'

import { formatDistanceToNowStrict } from 'date-fns'
import { Loader2, Plus } from 'lucide-react'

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
import type { MySuggestion } from '@/lib/plugins/drafts'
import { suggestPage } from '@/lib/plugins/paths'

import { useToast } from '@/hooks/use-toast'

import { PluginIcon } from './plugin-icon'

const WITHDRAW_FAILED = 'Could not withdraw it.'

function sentWords(savedAt: string) {
  const when = new Date(savedAt)
  return Date.now() - when.getTime() < 60_000
    ? 'Sent just now'
    : `Sent ${formatDistanceToNowStrict(when, { addSuffix: true })}`
}

/**
 * Profile › Plugins, for someone who suggests plugins: Write a plugin, and
 * what they sent that's still waiting for an administrator.
 */
export function MySuggestions({ initial }: { initial: MySuggestion[] }) {
  const [suggestions, setSuggestions] = useState(initial)
  return (
    <Card id="plugins-suggest" className="scroll-mt-28">
      <CardHeader className="flex-row flex-wrap items-start justify-between gap-3 space-y-0">
        <div className="min-w-0 space-y-1.5">
          <CardTitle>Suggest a plugin</CardTitle>
          <CardDescription>
            Write one for your administrators to review. None of it runs until
            they do.
          </CardDescription>
        </div>
        <Button variant="outline" size="sm" asChild>
          <Link href={suggestPage()}>
            <Plus aria-hidden="true" />
            Write a plugin
          </Link>
        </Button>
      </CardHeader>
      {suggestions.length > 0 && (
        <CardContent>
          <h3 className="mb-2 text-xs font-medium text-muted-foreground">
            Waiting for review
          </h3>
          <ul className="divide-y divide-border/60">
            {suggestions.map((suggestion) => (
              <SuggestionRow
                key={suggestion.id}
                suggestion={suggestion}
                onWithdrawn={() =>
                  setSuggestions((current) =>
                    current.filter((entry) => entry.id !== suggestion.id)
                  )
                }
              />
            ))}
          </ul>
        </CardContent>
      )}
    </Card>
  )
}

function SuggestionRow({
  suggestion,
  onWithdrawn,
}: {
  suggestion: MySuggestion
  onWithdrawn: () => void
}) {
  const { toast } = useToast()
  const [asking, setAsking] = useState(false)
  const [busy, setBusy] = useState(false)

  async function withdraw() {
    setBusy(true)
    try {
      await apiRequest(`/api/plugins/drafts/${suggestion.id}`, {
        method: 'DELETE',
        fallback: WITHDRAW_FAILED,
      })
      setAsking(false)
      onWithdrawn()
      toast({ title: `${suggestion.name} withdrawn` })
    } catch (failure) {
      toast({
        variant: 'destructive',
        title: 'Not withdrawn',
        description:
          failure instanceof Error ? failure.message : WITHDRAW_FAILED,
      })
    }
    setBusy(false)
  }

  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-2 py-3 first:pt-0 last:pb-0">
      <PluginIcon name={suggestion.icon} size="sm" />
      <div className="min-w-0 flex-1">
        <p className="break-words text-sm font-medium">
          {suggestion.name} {suggestion.version}
        </p>
        <p className="text-xs text-muted-foreground" suppressHydrationWarning>
          {suggestion.plugin ? `A new version of ${suggestion.plugin} · ` : ''}
          {sentWords(suggestion.savedAt)}
        </p>
      </div>
      <div className="flex gap-2">
        <Button variant="outline" size="sm" asChild>
          <Link href={suggestPage(suggestion.id)}>Edit</Link>
        </Button>
        <Button variant="ghost" size="sm" onClick={() => setAsking(true)}>
          Withdraw
        </Button>
      </div>
      <AlertDialog
        open={asking}
        onOpenChange={(open) => !open && !busy && setAsking(false)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Withdraw {suggestion.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              Administrators won’t see it anymore, and its code is deleted.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={(event) => {
                event.preventDefault()
                void withdraw()
              }}
              disabled={busy}
            >
              {busy && <Loader2 className="animate-spin" />}
              Withdraw
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </li>
  )
}
