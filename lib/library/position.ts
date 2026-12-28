import type { LibraryFilters } from './contract'

/** The history state key holding the library's place. */
export const HISTORY_POSITION = 'flareFileLibrary'

const asRecord = (value: unknown) =>
  value && typeof value === 'object' ? (value as Record<string, unknown>) : null

/** Canonical filters, including legacy page links, identify this history entry. */
export function libraryPositionKey(
  filters: LibraryFilters,
  scope?: string
): string {
  return JSON.stringify({
    scope,
    ...filters,
    folder: filters.folder ?? null,
    tag: filters.tag ?? null,
    types: [...filters.types].sort(),
    visibility: [...filters.visibility].sort(),
  })
}

export function readLibraryPosition(
  state: unknown,
  key: string,
  fallback: number
): number {
  const saved = asRecord(asRecord(state)?.[HISTORY_POSITION])
  if (!saved) return fallback
  const { filterKey, index } = saved
  return filterKey === key &&
    typeof index === 'number' &&
    Number.isSafeInteger(index) &&
    index >= 0
    ? index
    : fallback
}

/** Keeps the router's own state intact; no URL or history entry is added. */
export function withLibraryPosition(
  state: unknown,
  key: string,
  index: number
) {
  return { ...asRecord(state), [HISTORY_POSITION]: { filterKey: key, index } }
}
