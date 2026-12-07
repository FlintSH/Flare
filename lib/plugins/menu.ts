/**
 * Plugin actions as file menus show them: which files each appears on, and
 * how a review names those files. Browser-safe.
 */
import type { PluginIcon } from './icons'

/** An action as its manifest declares it, without its code. */
export interface ActionEntry {
  /** Its name in `actions`, used in routes and tests. */
  key: string
  /** The menu item. */
  title: string
  icon?: PluginIcon
  /**
   * MIME types (`image/png`, `image/*`) and extensions (`.md`), lowercase.
   * Empty: every file.
   */
  for: string[]
}

/** Whether an action appears on a file of this type and name. */
export function actionFits(
  patterns: readonly string[],
  file: { type: string; name: string }
) {
  if (!patterns.length) return true
  const type = file.type.toLowerCase()
  const name = file.name.toLowerCase()
  return patterns.some((pattern) =>
    pattern.startsWith('.')
      ? name.length > pattern.length && name.endsWith(pattern)
      : pattern.endsWith('/*')
        ? type.startsWith(pattern.slice(0, -1))
        : type === pattern
  )
}

const KINDS: Record<string, string> = {
  'image/*': 'images',
  'video/*': 'videos',
  'audio/*': 'audio files',
  'text/*': 'text files',
  'application/pdf': 'PDFs',
}

/** "images", "images or PDFs", "files". */
export function filesWords(patterns: readonly string[]) {
  if (!patterns.length) return 'files'
  const words = [
    ...new Set(patterns.map((pattern) => KINDS[pattern] ?? `${pattern} files`)),
  ]
  return words.length < 2
    ? words[0]
    : `${words.slice(0, -1).join(', ')} or ${words.at(-1)}`
}
