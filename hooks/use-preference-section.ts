import { useEffect, useState } from 'react'

import { readPreferenceSection } from '@/lib/preferences/navigation'
import { ROUTER_NAVIGATE_EVENT, useRouterContext } from '@/lib/router/context'

/** How long a card's address follows it while the page loads around it. */
const SETTLE_MS = 3000
/** What a reader does to move the page themselves. */
const READER_MOVES = ['wheel', 'touchstart', 'keydown', 'pointerdown'] as const

function sectionIn<T extends string>(
  search: URLSearchParams,
  sections: readonly [T, ...T[]]
) {
  const values = search.getAll('section')
  return readPreferenceSection(
    // Match the server's rejection of repeated query parameters.
    values.length > 1 ? values : values[0],
    sections,
    sections[0]
  )
}

export function usePreferenceSection<T extends string>(
  sections: readonly [T, ...T[]]
) {
  // While a link followed inside the app draws this page, the browser still
  // has the address of the one before it, so the first section comes from the
  // router.
  const { searchParams } = useRouterContext()
  const [navigation, setNavigation] = useState(() => ({
    section: sectionIn(searchParams, sections),
    hash: '',
  }))

  useEffect(() => {
    const ownerPathname = new URL(window.location.href).pathname
    const sync = (event?: Event) => {
      const current = new URL(window.location.href)
      if (current.pathname !== ownerPathname) return
      // Native anchor links update the browser URL; also sync the router so a
      // later save/refresh keeps that anchor instead of restoring its old URL.
      if (event?.type === 'hashchange') {
        window.history.replaceState(
          null,
          '',
          current.pathname + current.search + current.hash
        )
      }
      setNavigation({
        section: sectionIn(current.searchParams, sections),
        hash: current.hash,
      })
    }
    sync()
    window.addEventListener('popstate', sync)
    window.addEventListener('hashchange', sync)
    window.addEventListener(ROUTER_NAVIGATE_EVENT, sync)
    return () => {
      window.removeEventListener('popstate', sync)
      window.removeEventListener('hashchange', sync)
      window.removeEventListener(ROUTER_NAVIGATE_EVENT, sync)
    }
  }, [sections])

  useEffect(() => {
    if (!navigation.hash) return
    let anchor: string
    try {
      anchor = decodeURIComponent(navigation.hash.slice(1))
    } catch {
      return
    }
    const reveal = () => {
      const target = document.getElementById(anchor)
      if (!target || target.closest('[hidden]')) return
      let ancestor: HTMLElement | null = target
      while (ancestor) {
        if (ancestor instanceof HTMLDetailsElement) ancestor.open = true
        ancestor = ancestor.parentElement
      }
      target.scrollIntoView({ block: 'start' })
    }
    // Wait until the selected panel has mounted before revealing its target.
    const frame = window.requestAnimationFrame(reveal)
    // Cards then load their data and push the target away, so it is put back
    // until the page settles or the reader moves the page themselves.
    const settling =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(reveal)
    settling?.observe(document.body)
    const settled = () => settling?.disconnect()
    const timer = setTimeout(settled, SETTLE_MS)
    for (const moved of READER_MOVES)
      window.addEventListener(moved, settled, { passive: true })
    return () => {
      window.cancelAnimationFrame(frame)
      clearTimeout(timer)
      settled()
      for (const moved of READER_MOVES)
        window.removeEventListener(moved, settled)
    }
  }, [navigation])

  const selectSection = (
    section: T,
    { updateHistory = true }: { updateHistory?: boolean } = {}
  ) => {
    if (!sections.includes(section)) return
    const url = new URL(window.location.href)
    url.searchParams.set('section', section)
    // A card anchor belongs to its section, not to the next sidebar choice.
    url.hash = ''
    if (updateHistory && url.href !== window.location.href) {
      // Keep the page mounted so changing sections preserves unfinished edits.
      window.history.pushState(null, '', url.pathname + url.search)
    }
    setNavigation({ section, hash: '' })
  }

  return [navigation.section, selectSection] as const
}
