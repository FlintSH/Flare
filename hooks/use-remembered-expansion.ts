'use client'

import { useSyncExternalStore } from 'react'

// Start collapsed. When browser storage is blocked, remember changes in this tab.
const expansionWatchers = new Set<() => void>()
const expansionMemory = new Map<string, boolean>()

function readExpanded(key: string) {
  try {
    return expansionMemory.get(key) ?? localStorage.getItem(key) === 'open'
  } catch {
    return expansionMemory.get(key) ?? false
  }
}

function writeExpanded(key: string, open: boolean) {
  try {
    localStorage.setItem(key, open ? 'open' : 'closed')
    expansionMemory.delete(key)
  } catch {
    /* Storage can be disabled. The control still works. */
    expansionMemory.set(key, open)
  }
  expansionWatchers.forEach((watch) => watch())
}

function watchExpanded(watch: () => void) {
  expansionWatchers.add(watch)
  return () => {
    expansionWatchers.delete(watch)
  }
}

export function useRememberedExpansion(key: string) {
  const expanded = useSyncExternalStore(
    watchExpanded,
    () => readExpanded(key),
    () => false
  )
  return [expanded, () => writeExpanded(key, !expanded)] as const
}
