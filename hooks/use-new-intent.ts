'use client'

import { useEffect, useRef } from 'react'

import { useSearchParams } from '@/lib/router/navigation'
import type { UploaderClientId } from '@/lib/uploads/uploader-clients/catalog'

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
  | UploaderClientId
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
  const [pathname, search] = path.split('?')
  const params = new URLSearchParams(search)
  params.set(NEW_INTENT_PARAM, kind)
  return `${pathname}?${params}${hash ? `#${hash}` : ''}`
}

/**
 * Calls `open` when the address asks for a new <kind>. `enabled` waits for
 * whatever the dialog needs (a permission, a loaded list) before answering.
 */
export function useNewIntent<Kind extends NewIntent>(
  kind: Kind | readonly Kind[],
  open: (intent: Kind) => void,
  enabled = true
) {
  const params = useSearchParams()
  const request = params.get(NEW_INTENT_PARAM)
  const asked = (typeof kind === 'string' ? [kind] : kind).find(
    (intent) => intent === request
  )
  const openRef = useRef(open)
  useEffect(() => {
    openRef.current = open
  })
  useEffect(() => {
    if (!asked || !enabled) return
    const url = new URL(window.location.href)
    url.searchParams.delete(NEW_INTENT_PARAM)
    window.history.replaceState(null, '', url.pathname + url.search + url.hash)
    openRef.current(asked)
  }, [asked, enabled])
}
