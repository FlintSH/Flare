import { onDemand } from '@/components/shared/on-demand'

/** The file sheet, whose code comes on first use. */
export const FileSheet = onDemand(() =>
  import('./file-sheet').then((module) => module.FileSheet)
)

/** Fetches the file sheet's code ahead of a click, from a card's hover or focus. */
export const preloadFileSheet = () => FileSheet.preload()
