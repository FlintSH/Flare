import { onDemand } from '@/components/shared/on-demand'

/** The file sheet, whose code comes on first use. */
export const FileSheet = onDemand(() =>
  import('./file-sheet').then((module) => module.FileSheet)
)
