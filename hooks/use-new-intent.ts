'use client'

import { useEffect, useRef } from 'react'

import { useSearchParams } from 'next/navigation'

/**
 * `?new=<kind>` asks the page that owns <kind> to open its form, so search
 * and links elsewhere can start something without a second click. The page
 * opens it once and takes the parameter out of the address, so a reload or
 * Back doesn't open it again.
 */
export const NEW_INTENT_PARAM = 'new'

export type NewIntent =
  | 'token'
  | 'tool'
  | 'agent'
  | 'webhook'
  | 'profile'
  | 'default'
  | 'folder'
  | 'tag'
  | 'invite'
  | 'user'
  | 'role'

/** `href` with the request to start a new <kind> there. Keeps its hash. */
export function newIntentHref(href: string, kind: NewIntent) {
  const [path, hash] = href.split('#')
  const separator = path.includes('?') ? '&' : '?'
  return `${path}${separator}${NEW_INTENT_PARAM}=${kind}${hash ? `#${hash}` : ''}`
}

/**
 * Calls `open` when the address asks for a new <kind>. `enabled` waits for
 * whatever the dialog needs (a permission, a loaded list) before answering.
 */
export function useNewIntent(
  kind: NewIntent,
  open: () => void,
  enabled = true
) {
  const params = useSearchParams()
  const asked = params.get(NEW_INTENT_PARAM) === kind
  const openRef = useRef(open)
  useEffect(() => {
    openRef.current = open
  })
  useEffect(() => {
    if (!asked || !enabled) return
    const url = new URL(window.location.href)
    url.searchParams.delete(NEW_INTENT_PARAM)
    window.history.replaceState(null, '', url.pathname + url.search + url.hash)
    openRef.current()
  }, [asked, enabled])
}
