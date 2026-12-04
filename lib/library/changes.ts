import type { QueryClient } from '@tanstack/react-query'

/**
 * The account queries drawn from the library's files: its lists, and the
 * counts of the files that words match.
 */
export const LIBRARY_LISTS = {
  tags: 'vault-tags',
  folders: 'vault-folders',
  fileTypes: 'library-file-types',
  matchCounts: 'library-match-counts',
} as const

export type LibraryList = (typeof LIBRARY_LISTS)[keyof typeof LIBRARY_LISTS]

const lists: readonly unknown[] = Object.values(LIBRARY_LISTS)
const openLibraries = new Set<() => void>()

/**
 * Shows a change to the library everywhere, once each: every open library
 * reloads its files, and the tag, folder and file type lists and the match
 * counts load again. Resolves once they have loaded.
 */
export async function libraryChanged(client: QueryClient) {
  openLibraries.forEach((reload) => reload())
  await client.invalidateQueries({
    predicate: ({ queryKey }) => lists.includes(queryKey[0]),
  })
}

/** Calls `reload` after every library change until the returned function runs. */
export function onLibraryChange(reload: () => void) {
  openLibraries.add(reload)
  return () => {
    openLibraries.delete(reload)
  }
}
