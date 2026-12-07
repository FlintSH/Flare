'use client'

import { useEffect, useSyncExternalStore } from 'react'

import { FileType } from '@/types/components/file'
import { Loader2 } from 'lucide-react'

import { PluginMenuIcon } from '@/components/plugins/plugin-icon'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { ToastAction } from '@/components/ui/toast'

import { RefusedRequest, apiRequest } from '@/lib/client/request'
import type { MenuAction } from '@/lib/plugins/actions'
import { actionFits } from '@/lib/plugins/menu'

import { toast } from '@/hooks/use-toast'

/**
 * Plugin actions in file menus. The list is loaded once and refreshed when
 * the page comes back after a minute, so a plugin turned on or off shows up
 * without a reload. Each action appears only on files that match its `for`;
 * the library lists only the person's own files, and the server checks that
 * again.
 */
type Store = {
  actions: MenuAction[]
  loadedAt: number
  /** `pluginId:key:fileId` of each action still running. */
  running: ReadonlySet<string>
}

const STALE_MS = 60_000
let store: Store = { actions: [], loadedAt: 0, running: new Set() }
let loading: Promise<void> | null = null
const listeners = new Set<() => void>()

function update(next: Partial<Store>) {
  store = { ...store, ...next }
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function refresh() {
  if (loading || Date.now() - store.loadedAt < STALE_MS) return
  loading = apiRequest<{ actions: MenuAction[] }>('/api/plugins/actions')
    .then(({ actions }) => update({ actions, loadedAt: Date.now() }))
    // Without the list, menus show Flare's own items only; it's asked again later.
    .catch(() => update({ loadedAt: Date.now() - STALE_MS / 2 }))
    .finally(() => {
      loading = null
    })
}

/** The plugin actions that appear on this file. */
export function useFileMenuActions(file: FileType): MenuAction[] {
  const actions = useSyncExternalStore(
    subscribe,
    () => store.actions,
    () => store.actions
  )
  useEffect(() => {
    refresh()
    const onVisible = () => {
      if (document.visibilityState === 'visible') refresh()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [])
  return actions.filter((action) =>
    actionFits(action.for, { type: file.mimeType, name: file.name })
  )
}

const runKey = (action: MenuAction, file: FileType) =>
  `${action.pluginId}:${action.key}:${file.id}`

type Answer = { copy?: string; toast?: string }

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

/** Runs an action on a file and says what came of it. */
async function runAction(action: MenuAction, file: FileType) {
  const key = runKey(action, file)
  if (store.running.has(key)) return
  update({ running: new Set(store.running).add(key) })
  const answer = apiRequest<Answer>(
    `/api/plugins/${encodeURIComponent(action.pluginId)}/actions/${encodeURIComponent(action.key)}`,
    { body: { fileId: file.id }, fallback: `${action.title} didn’t work.` }
  )
  const copied = copyWhenAnswered(answer)
  try {
    const value = await answer
    if (value.copy !== undefined) {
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
  }
  const running = new Set(store.running)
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
    () => store.running,
    () => store.running
  )
  return actions.map((action) => {
    const busy = running.has(runKey(action, file))
    return (
      <DropdownMenuItem
        key={`${action.pluginId}:${action.key}`}
        disabled={busy}
        onSelect={() => void runAction(action, file)}
      >
        {busy ? (
          <Loader2 className="animate-spin" aria-hidden="true" />
        ) : (
          <PluginMenuIcon name={action.icon} />
        )}
        {action.title}
      </DropdownMenuItem>
    )
  })
}
