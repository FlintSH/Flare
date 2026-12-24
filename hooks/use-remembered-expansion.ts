import { useStoredValue } from './use-stored-value'

/** Whether a section is open, remembered in this browser. Starts collapsed. */
export function useRememberedExpansion(key: string) {
  const [saved, save] = useStoredValue(key)
  const expanded = saved === 'open'
  return [expanded, () => save(expanded ? 'closed' : 'open')] as const
}
