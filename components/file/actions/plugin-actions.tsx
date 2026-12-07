'use client'

import { useSyncExternalStore } from 'react'

import { FileType } from '@/types/components/file'
import { Loader2 } from 'lucide-react'

import { PluginMenuIcon } from '@/components/plugins/plugin-icon'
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
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { ToastAction } from '@/components/ui/toast'

import { RefusedRequest, apiRequest } from '@/lib/client/request'
import type { MenuAction } from '@/lib/plugins/actions'
import type { ActionQuestion } from '@/lib/plugins/confirmations'

import { toast } from '@/hooks/use-toast'

import {
  closeQuestion,
  readStore,
  refresh,
  runKey,
  showQuestion,
  subscribe,
  update,
} from './plugin-action-store'

type Answer = { copy?: string; toast?: string; confirm?: ActionQuestion }

/**
 * Starts writing to the clipboard now, at the tap, with text that arrives
 * once the action answers. Safari refuses a write that starts after the
 * round trip. Answers whether the text was copied.
 */
function copyWhenAnswered(answer: Promise<Answer>): Promise<boolean> {
  if (typeof ClipboardItem === 'undefined' || !navigator.clipboard?.write)
    return Promise.resolve(false)
  const text = answer.then((value) => {
    if (value.copy === undefined) throw new Error('Nothing to copy')
    return new Blob([value.copy], { type: 'text/plain' })
  })
  text.catch(() => {})
  try {
    return navigator.clipboard
      .write([new ClipboardItem({ 'text/plain': text })])
      .then(
        () => true,
        () => false
      )
  } catch {
    return Promise.resolve(false)
  }
}

async function copyLater(text: string) {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    return false
  }
}

/**
 * The button that opened the menu an item is in. The menu is still closing
 * when the question opens, so focus goes back to this rather than to the
 * item that's gone.
 */
function menuTrigger(item: EventTarget | null): HTMLElement | null {
  const menu = item instanceof Element ? item.closest('[role="menu"]') : null
  const id = menu?.getAttribute('aria-labelledby')
  return id ? document.getElementById(id) : null
}

/**
 * Runs an action on a file and says what came of it. An action that sends
 * requests is asked about first; `confirmation` is the token of the yes.
 */
async function runAction(
  action: MenuAction,
  file: FileType,
  confirmation?: string,
  returnTo: HTMLElement | null = null
) {
  const key = runKey(action, file)
  if (readStore().running.has(key)) return
  update({ running: new Set(readStore().running).add(key) })
  const answer = apiRequest<Answer>(
    `/api/plugins/${encodeURIComponent(action.pluginId)}/actions/${encodeURIComponent(action.key)}`,
    {
      body: { fileId: file.id, ...(confirmation && { confirmation }) },
      fallback: `${action.title} didn’t work.`,
    }
  )
  // An action that asks first answers the question, not text to copy.
  const copied =
    action.asks && !confirmation
      ? Promise.resolve(false)
      : copyWhenAnswered(answer)
  try {
    const value = await answer
    // Asked first, or again because the file changed since the yes.
    if (value.confirm)
      showQuestion({ action, file, ask: value.confirm, returnTo })
    else if (value.copy !== undefined) {
      const text = value.copy
      if ((await copied) || (await copyLater(text))) toast({ title: 'Copied' })
      else
        // The browser refused both: one more tap copies it.
        toast({
          title: `${action.title} is ready`,
          action: (
            <ToastAction altText="Copy" onClick={() => void copyLater(text)}>
              Copy
            </ToastAction>
          ),
        })
    } else toast({ title: value.toast ?? 'Done' })
  } catch (error) {
    toast({
      title:
        error instanceof RefusedRequest
          ? error.message
          : `${action.title} didn’t work.`,
      variant: 'destructive',
    })
    // Updated, paused or removed since the menu was loaded.
    if (
      error instanceof RefusedRequest &&
      (error.status === 409 || error.status === 404)
    )
      refresh(true)
  }
  const running = new Set(readStore().running)
  running.delete(key)
  update({ running })
}

/** Menu items for the plugin actions that appear on a file. */
export function PluginActionItems({
  file,
  actions,
}: {
  file: FileType
  actions: MenuAction[]
}) {
  const running = useSyncExternalStore(
    subscribe,
    () => readStore().running,
    () => readStore().running
  )
  return (
    <>
      {actions.map((action) => {
        const busy = running.has(runKey(action, file))
        return (
          <DropdownMenuItem
            key={`${action.pluginId}:${action.key}`}
            disabled={busy}
            onSelect={(event) =>
              void runAction(action, file, undefined, menuTrigger(event.target))
            }
          >
            {busy ? (
              <Loader2 className="animate-spin" aria-hidden="true" />
            ) : (
              <PluginMenuIcon name={action.icon} />
            )}
            {action.title}
          </DropdownMenuItem>
        )
      })}
    </>
  )
}

/**
 * The question an action that sends requests asks before it runs, such as
 * “Post harbour-dawn.png to Discord?”. Mounted once, where file menus are.
 */
export function PluginActionQuestion() {
  const { question, asking } = useSyncExternalStore(
    subscribe,
    readStore,
    readStore
  )
  return (
    <AlertDialog
      open={asking}
      onOpenChange={(open) => {
        if (!open) closeQuestion()
      }}
    >
      {/* Each question is a dialog of its own, opening with Cancel focused,
          so an Enter meant for the last one can't answer the next unread. */}
      <AlertDialogContent
        key={question?.ask.token}
        onCloseAutoFocus={(event) => {
          const target = question?.returnTo
          if (!target?.isConnected) return
          event.preventDefault()
          target.focus()
        }}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>{question?.ask.title}</AlertDialogTitle>
          <AlertDialogDescription>{question?.ask.text}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction
            onClick={() => {
              if (question)
                void runAction(
                  question.action,
                  question.file,
                  question.ask.token,
                  question.returnTo
                )
            }}
          >
            {question?.ask.button}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
