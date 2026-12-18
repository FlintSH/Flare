/** Drafts and files stay in tab memory until the receiving page takes them. */
export type Handoff =
  | {
      kind: 'text'
      text: string
      /** Opened as a private paste (it carries a credential). */
      private?: boolean
    }
  | { kind: 'files'; files: readonly File[] }

let waiting: Handoff | null = null

const HANDOFF_EVENT = 'flare:handoff'

export function handOff(handoff: Handoff) {
  waiting = handoff
  if (typeof window === 'undefined') return
  // A page that's already open (Find used on Paste itself) takes it now.
  window.dispatchEvent(new Event(HANDOFF_EVENT))
}

/** Calls `take` whenever something is handed over while a page is open. */
export function onHandoff(take: () => void) {
  if (typeof window === 'undefined') return () => {}
  window.addEventListener(HANDOFF_EVENT, take)
  return () => window.removeEventListener(HANDOFF_EVENT, take)
}

/** What was handed to a page of this kind, once. */
export function takeHandoff<Kind extends Handoff['kind']>(
  kind: Kind
): Extract<Handoff, { kind: Kind }> | null {
  if (waiting?.kind !== kind) return null
  const taken = waiting as Extract<Handoff, { kind: Kind }>
  waiting = null
  return taken
}
