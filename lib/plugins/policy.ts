/**
 * What a plugin can do, in words, from what it was granted: never from what
 * its author says it does. The review screen, the plugin's page and its
 * runs all use these lines, and a unit test maps every trigger and
 * permission to them, so the words can't drift from what the host enforces
 * (`results.ts`, `uploads.ts`). Browser-safe.
 */
import type { PluginHook, PluginPermission } from './manifest'

export interface PowerBlock {
  trigger: PluginHook
  /** When it runs: "Before each upload is saved". */
  title: string
  lines: string[]
}

export const PERMISSION_WORDS: Record<PluginPermission, string> = {
  'files:organize': 'Rename, tag and move files',
  'files:share': 'Make files private',
  'files:delete': 'Set files to expire and be deleted',
  'uploads:refuse': 'Refuse uploads',
}

/** One block per trigger the plugin has, each with what it gets and can do there. */
export function powers(
  hooks: readonly PluginHook[],
  permissions: readonly PluginPermission[]
): PowerBlock[] {
  const has = (permission: PluginPermission) => permissions.includes(permission)
  const blocks: PowerBlock[] = []
  if (hooks.includes('onUpload')) {
    const lines = [
      'Sees the name, type, size, folder and visibility of every upload',
    ]
    if (has('uploads:refuse')) lines.push('Can refuse it, with its own message')
    if (has('files:organize'))
      lines.push('Can rename, tag and move it (not into shared folders)')
    if (has('files:organize') && has('files:delete'))
      lines.push('Can set it to expire and be deleted, if it has no expiry')
    if (has('files:share')) lines.push('Can make it private')
    if (has('files:organize') && has('files:share'))
      lines.push('Can set it to become private later, if it has no expiry')
    blocks.push({
      trigger: 'onUpload',
      title: 'Before each upload is saved',
      lines,
    })
  }
  return blocks
}

/** Who a plugin runs for. Every plugin is instance-wide in this version. */
export const RUNS_FOR = 'Runs for everyone’s uploads'
