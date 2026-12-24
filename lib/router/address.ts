/** `pathname` without a trailing slash: `/dashboard/upload/` is one page too. */
export function normalizePathname(pathname: string): string {
  return pathname.length > 1 && pathname.endsWith('/')
    ? pathname.slice(0, -1)
    : pathname
}

/** `search` as an address has it: empty, or starting with `?`. */
export function normalizeSearch(search: string): string {
  if (!search || search === '?') return ''
  return search.startsWith('?') ? search : `?${search}`
}
