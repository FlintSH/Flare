import { useSyncExternalStore } from 'react'

const watchers = new Set<() => void>()
/** What this tab chose where browser storage refused it. */
const unsaved = new Map<string, string>()

function read(key: string) {
  try {
    return unsaved.get(key) ?? localStorage.getItem(key)
  } catch {
    return unsaved.get(key) ?? null
  }
}

function watch(changed: () => void) {
  watchers.add(changed)
  return () => {
    watchers.delete(changed)
  }
}

/** A choice kept in this browser, or in this tab where storage is blocked. */
export function useStoredValue(key: string) {
  const value = useSyncExternalStore(
    watch,
    () => read(key),
    () => null
  )
  const save = (next: string) => {
    try {
      localStorage.setItem(key, next)
      unsaved.delete(key)
    } catch {
      unsaved.set(key, next)
    }
    for (const changed of watchers) changed()
  }
  return [value, save] as const
}
