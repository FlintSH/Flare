'use client'

import { useEffect, useRef } from 'react'

const ANNOUNCER_TAG = 'flare-route-announcer'

/** The live region, in a shadow root so no page style can reach it. */
function announcerNode(): HTMLElement {
  const existing = document.getElementsByTagName(ANNOUNCER_TAG)[0]
  const node = existing?.shadowRoot?.firstElementChild
  if (node instanceof HTMLElement) return node
  const container = document.createElement(ANNOUNCER_TAG)
  container.style.cssText = 'position:absolute'
  const announcer = document.createElement('div')
  announcer.setAttribute('aria-live', 'assertive')
  announcer.setAttribute('role', 'alert')
  announcer.style.cssText =
    'position:absolute;border:0;height:1px;margin:-1px;padding:0;width:1px;clip:rect(0 0 0 0);overflow:hidden;white-space:nowrap;word-wrap:normal'
  container.attachShadow({ mode: 'open' }).appendChild(announcer)
  document.body.appendChild(container)
  return announcer
}

/**
 * Tells screen readers which page a client-side navigation opened, by its
 * title (or its heading when it has none), as Next.js's route announcer did.
 * The first page isn't announced: screen readers read it on load. Render it
 * after the pages, so the new page has set its title by the time this reads.
 */
export function RouteAnnouncer({ visit }: { visit: string }) {
  const previousTitle = useRef<string | undefined>(undefined)

  // A live region has to be in the page before it changes to be read out.
  useEffect(() => {
    announcerNode()
    return () => {
      const container = document.getElementsByTagName(ANNOUNCER_TAG)[0]
      if (container?.isConnected) container.remove()
    }
  }, [])

  useEffect(() => {
    let title = document.title
    if (!title) {
      const heading = document.querySelector('h1')
      title = heading?.innerText || heading?.textContent || ''
    }
    if (previousTitle.current !== undefined && previousTitle.current !== title)
      announcerNode().textContent = title
    previousTitle.current = title
  }, [visit])

  return null
}
