import { createContext } from 'react'

/** What a value set on a chip is called, and going back from it. */
export type ChipWording = {
  /** Added to a changed chip's name for screen readers. */
  changed: string
  /**
   * The row that goes back to the value underneath. Null where nothing is
   * underneath: no chip is marked as changed, and none offers the way back.
   */
  reset: string | null
}

const UPLOAD_WORDING: ChipWording = {
  changed: 'changed for this upload',
  reset: 'Use saved setting',
}

export const SETTINGS_WORDING: ChipWording = {
  changed: 'set here',
  reset: 'Use inherited setting',
}

/** The Default's settings: everything else inherits from them. */
export const DEFAULT_WORDING: ChipWording = { changed: '', reset: null }

/** The words of the chips inside: the upload bar's unless given. */
export const ChipWordingContext = createContext(UPLOAD_WORDING)
