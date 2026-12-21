'use client'

import {
  type ReactNode,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react'

import { TagManager } from '@/components/dashboard/library-dialogs'
import { onDemand } from '@/components/shared/on-demand'

import { onOpenFind } from '@/lib/client/find'
import { libraryHref } from '@/lib/library/contract'
import type { InstanceFeatures } from '@/lib/navigation/places'
import { useRouter } from '@/lib/router/navigation'

const FindPalette = onDemand(() =>
  import('@/components/find/find-palette').then((module) => module.FindPalette)
)

interface FindHostValue {
  features: InstanceFeatures
  /** Opens the tag manager over whatever page this is: its list, or a new tag. */
  manageTags: (start?: 'new') => void
}

const FindContext = createContext<FindHostValue | null>(null)

/** What a search field on a dashboard page needs from the dashboard. */
export function useFindHost() {
  const host = useContext(FindContext)
  if (!host) throw new Error('useFindHost needs a FindHost above it')
  return host
}

/**
 * Search for the whole dashboard: ⌘K, or Search in the account menu, opens
 * it over any page. Files also has its own field, for the library alone.
 */
export function FindHost({
  features,
  children,
}: {
  features: InstanceFeatures
  children: ReactNode
}) {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [managingTags, setManagingTags] = useState<false | 'list' | 'new'>(
    false
  )

  const start = useCallback(() => FindPalette.show(() => setOpen(true)), [])
  useEffect(() => onOpenFind(start), [start])
  // Its code is on its way by the time the keys come up.
  useEffect(() => {
    const warm = (event: KeyboardEvent) => {
      if (event.key === 'Meta' || event.key === 'Control') FindPalette.preload()
    }
    window.addEventListener('keydown', warm)
    return () => window.removeEventListener('keydown', warm)
  }, [])
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (
        event.key.toLowerCase() !== 'k' ||
        !(event.metaKey || event.ctrlKey) ||
        event.altKey ||
        event.shiftKey ||
        event.isComposing ||
        // An editor that uses the keys itself (Paste's code editor) keeps them.
        event.defaultPrevented
      )
        return
      event.preventDefault()
      if (open) return setOpen(false)
      // A sheet or dialog has the page; search waits until it's closed. A
      // popover (the library's Filter panel) gives way to it instead.
      if (
        [
          ...document.querySelectorAll('[role="dialog"], [role="alertdialog"]'),
        ].some(
          (dialog) => !dialog.closest('[data-radix-popper-content-wrapper]')
        )
      )
        return
      start()
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [open, start])

  const manageTags = useCallback(
    (start?: 'new') => TagManager.show(() => setManagingTags(start ?? 'list')),
    []
  )
  const value = useMemo(
    () => ({ features, manageTags }),
    [features, manageTags]
  )

  return (
    <FindContext.Provider value={value}>
      {children}
      {open && (
        <FindPalette
          features={features}
          onClose={() => setOpen(false)}
          onManageTags={manageTags}
        />
      )}
      {managingTags && (
        <TagManager
          open
          onOpenChange={(showing) => {
            if (!showing) setManagingTags(false)
          }}
          // "New tag" in search opens the manager on its form, not its list.
          {...(managingTags === 'new' && { startNew: true })}
          // Files filtered by a tag that's gone would show nothing.
          onDeleted={(id) => {
            const { pathname, search } = window.location
            const params = new URLSearchParams(search)
            if (pathname !== libraryHref() || params.get('tag') !== id) return
            params.delete('tag')
            const kept = params.toString()
            router.replace(kept ? `${pathname}?${kept}` : pathname)
          }}
        />
      )}
    </FindContext.Provider>
  )
}
