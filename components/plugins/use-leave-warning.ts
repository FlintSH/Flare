import { useEffect } from 'react'

/**
 * Asks before the tab closes or reloads while `unsaved`: the editor's code
 * lives only in this tab until it's installed.
 */
export function useLeaveWarning(unsaved: boolean) {
  useEffect(() => {
    if (!unsaved) return
    const warn = (event: BeforeUnloadEvent) => event.preventDefault()
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [unsaved])
}
