/**
 * What a plugin can do, in words, from what it was granted: never from what
 * its author says it does. The review screen, the plugin's page and its
 * runs all use these lines, and a unit test maps every trigger and
 * permission to them, so the words can't drift from what the host enforces
 * (`results.ts`, `uploads.ts`). Browser-safe.
 */
import type { PluginHook, PluginPermission } from './manifest'
import { type ActionEntry, filesWords } from './menu'

/** A hook, or one action: `action:markdown`. */
export type PowerTrigger = PluginHook | `action:${string}`

export interface PowerBlock {
  trigger: PowerTrigger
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

/** `a.com`, `a.com and b.com`, `a.com, b.com and c.com`; any words, in fact. */
export function hostList(hosts: readonly string[]) {
  return hosts.length < 2
    ? (hosts[0] ?? '')
    : `${hosts.slice(0, -1).join(', ')} and ${hosts.at(-1)}`
}

/** "When someone picks Copy as Markdown on one of their own images". */
export function actionTitle(action: Pick<ActionEntry, 'title' | 'for'>) {
  return `When someone picks ${action.title} on one of their own ${filesWords(action.for)}`
}

/**
 * What an action gets and can do. Actions change no files, whatever the
 * plugin's permissions; with hosts, one can send what it got to them, and
 * Flare asks the person each time.
 */
function actionLines(network: readonly string[]) {
  return [
    'Sees that file’s name, type, size, folder and visibility',
    'Gets its links, even if it’s private, but only the page of a file with a password',
    ...(network.length
      ? [`Can send any of this to ${hostList(network)}, after asking them`]
      : []),
    'Can copy text for them or show them a message',
  ]
}

/**
 * One block per trigger the plugin has, each with what it gets and can do
 * there: its hooks, then each of its actions. `network` is what it may send
 * to, which background hooks and actions use; upload checks can't send.
 */
export function powers(
  hooks: readonly PluginHook[],
  permissions: readonly PluginPermission[],
  network: readonly string[] = [],
  actions: readonly ActionEntry[] = []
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
  for (const action of actions)
    blocks.push({
      trigger: `action:${action.key}`,
      title: actionTitle(action),
      lines: actionLines(network),
    })
  return blocks
}

/**
 * Who a plugin runs for: everyone, or the people who turn it on in their
 * profile. One with only actions runs when people pick them on their own
 * files.
 */
export function runsFor(
  hooks: readonly PluginHook[],
  actions: readonly unknown[],
  audience: 'everyone' | 'opt-in' = 'everyone'
) {
  const uploads = hooks.length || !actions.length
  if (audience === 'opt-in')
    return uploads
      ? 'Runs for the people who turn it on, on their own uploads'
      : 'Runs for the people who turn it on, on their own files'
  return uploads
    ? 'Runs for everyone’s uploads'
    : 'Runs for everyone, on their own files'
}

/**
 * What a plugin does to someone's own files, in two short sentences for
 * their profile, from what it was granted: "Runs after your new files are
 * ready. Can send their details to discord.com."
 */
export function personalSummary(
  hooks: readonly PluginHook[],
  permissions: readonly PluginPermission[],
  network: readonly string[] = [],
  actions: readonly Pick<ActionEntry, 'title'>[] = []
) {
  const has = (permission: PluginPermission) => permissions.includes(permission)
  const changes = hooks.length > 0
  const when = [
    ...(hooks.includes('onUpload') ? ['before your uploads are saved'] : []),
    ...(hooks.includes('onFileReady')
      ? ['after your new files are ready']
      : []),
    ...(actions.length
      ? [`when you pick ${actions.map((action) => action.title).join(' or ')}`]
      : []),
  ]
  const can = [
    ...(changes && has('uploads:refuse') && hooks.includes('onUpload')
      ? ['refuse an upload']
      : []),
    ...(changes && has('files:organize')
      ? [
          hooks.includes('onUpload')
            ? 'rename, tag and move them'
            : 'tag and move them',
        ]
      : []),
    ...(changes && has('files:organize') && has('files:delete')
      ? ['set them to expire']
      : []),
    ...(changes && has('files:share') ? ['make them private'] : []),
    ...(network.length && (hooks.includes('onFileReady') || actions.length)
      ? [
          // An action asks each time; a background hook doesn't.
          `send their details to ${hostList(network)}${
            hooks.includes('onFileReady') ? '' : ' after asking you'
          }`,
        ]
      : []),
    ...(actions.length ? ['copy text for you or show you a message'] : []),
  ]
  return [
    `Runs ${hostList(when.length ? when : ['on your uploads'])}.`,
    can.length ? `Can ${hostList(can)}.` : 'Changes nothing and sends nothing.',
  ].join(' ')
}
