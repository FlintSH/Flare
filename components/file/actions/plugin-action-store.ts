'use client'

import { useEffect, useSyncExternalStore } from 'react'

import { FileType } from '@/types/components/file'

import { apiRequest } from '@/lib/client/request'
import type { MenuAction } from '@/lib/plugins/actions'
import type { ActionQuestion } from '@/lib/plugins/confirmations'
import { actionFits } from '@/lib/plugins/menu'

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
  /** What an action that sends requests asks before it runs. */
  question: Question | null
  /** Whether the question is showing; it stays set while the dialog closes. */
  asking: boolean
  /** Questions that came while one was showing, asked in turn. */
  waiting: readonly Question[]
}

export type Question = {
  action: MenuAction
  file: FileType
  ask: ActionQuestion
  /** The button that opened the menu, which gets focus back. */
  returnTo: HTMLElement | null
}

const STALE_MS = 60_000
let store: Store = {
  actions: [],
  loadedAt: 0,
  running: new Set(),
  question: null,
  asking: false,
  waiting: [],
}
let loading: Promise<void> | null = null
const listeners = new Set<() => void>()

export function update(next: Partial<Store>) {
  store = { ...store, ...next }
  for (const listener of listeners) listener()
}

export function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function refresh(force = false) {
  if (loading || (!force && Date.now() - store.loadedAt < STALE_MS)) return
  loading = apiRequest<{ actions: MenuAction[] }>('/api/plugins/actions')
    .then(({ actions }) => update({ actions, loadedAt: Date.now() }))
    // Without the list, menus show Flare's own items only; it's asked again later.
    .catch(() => update({ loadedAt: Date.now() - STALE_MS / 2 }))
    .finally(() => {
      loading = null
    })
}

/** The plugin actions that appear on this file. */
/**
 * After a plugin changed, such as one turned on in Profile › Plugins: the
 * next menu asks for the list again instead of waiting out the minute.
 */
export function invalidate() {
  const stale = () => {
    store = { ...store, loadedAt: 0 }
  }
  stale()
  // A list already on its way may predate the change.
  void loading?.then(stale)
}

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

/**
 * Shows a question, or keeps it until the one showing is answered, so the
 * words never change under the person's cursor.
 */
export function showQuestion(question: Question) {
  if (store.asking) update({ waiting: [...store.waiting, question] })
  else update({ question, asking: true })
}

/** Closes the question showing; the next one waiting, if any, follows. */
export function closeQuestion() {
  const [next, ...rest] = store.waiting
  update(
    next ? { question: next, waiting: rest, asking: true } : { asking: false }
  )
}

/** What the menus know now. */
export const readStore = () => store

export const runKey = (action: MenuAction, file: FileType) =>
  `${action.pluginId}:${action.key}:${file.id}`
