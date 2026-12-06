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

/** `a.com`, `a.com and b.com`, `a.com, b.com and c.com`. */
export function hostList(hosts: readonly string[]) {
  return hosts.length < 2
    ? (hosts[0] ?? '')
    : `${hosts.slice(0, -1).join(', ')} and ${hosts.at(-1)}`
}

/**
 * One block per trigger the plugin has, each with what it gets and can do
 * there. `network` is what it may send to, which only background hooks use.
 */
export function powers(
  hooks: readonly PluginHook[],
  permissions: readonly PluginPermission[],
  network: readonly string[] = []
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
  if (hooks.includes('onFileReady')) {
    const lines = [
      'Sees the name, type, size, folder and visibility of each new file, and its link if anyone with the link can open it',
    ]
    if (network.length)
      lines.push(`Can send these details to ${hostList(network)}`)
    if (has('files:organize'))
      lines.push('Can tag and move it (not into shared folders)')
    if (has('files:organize') && has('files:delete'))
      lines.push('Can set it to expire and be deleted, if it has no expiry')
    if (has('files:share')) lines.push('Can make it private')
    if (has('files:organize') && has('files:share'))
      lines.push('Can set it to become private later, if it has no expiry')
    lines.push('Keeps its own data for each person')
    blocks.push({
      trigger: 'onFileReady',
      title: 'After each new file is ready, in the background',
      lines,
    })
  }
  return blocks
}

/** Who a plugin runs for. Every plugin is instance-wide in this version. */
export const RUNS_FOR = 'Runs for everyone’s uploads'
