import { useEffect, useRef } from 'react'

/**
 * Tells screen readers which page a client-side navigation opened, by its
 * title (or its heading when it has none). The first page isn't announced:
 * screen readers read it on load. Render it after the pages, so the new page
 * has set its title by the time this reads.
 */
export function RouteAnnouncer({ visit }: { visit: string }) {
  const region = useRef<HTMLDivElement>(null)
  const previousTitle = useRef<string | undefined>(undefined)

  useEffect(() => {
    let title = document.title
    if (!title) {
      const heading = document.querySelector('h1')
      title = heading?.innerText || heading?.textContent || ''
    }
    if (previousTitle.current !== undefined && previousTitle.current !== title)
      region.current!.textContent = title
    previousTitle.current = title
  }, [visit])

  return (
    <div ref={region} role="alert" aria-live="assertive" className="sr-only" />
  )
}
