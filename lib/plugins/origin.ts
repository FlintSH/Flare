/**
 * Where an installed plugin came from, and what can update it. A link is
 * kept on the server for Check for update; everything sent to a browser
 * names only its host. Browser-safe.
 */
import type { ExampleKey } from './examples'

/** As stored on the plugin. */
export type StoredOrigin =
  | { kind: 'example'; example: ExampleKey }
  | { kind: 'link'; url: string; host: string; via?: string }
  | { kind: 'file'; name?: string }
  | { kind: 'editor' }
  /** Saved by an agent as a draft: the account it acted for, and the name its connection goes by. */
  | { kind: 'agent'; by: string; via?: string }
  /** Sent by someone who suggests plugins, from their profile. */
  | { kind: 'suggested'; by: string }
  /** A plugin from Flare, a link, a file or an agent, changed in the editor: it no longer updates. */
  | { kind: 'edited'; version: string; from: string }

/** As a browser sees it: a link is its host. */
export type OriginView =
  | Exclude<StoredOrigin, { kind: 'link' }>
  | { kind: 'link'; host: string; via?: string }

export function originView(origin: StoredOrigin): OriginView {
  if (origin.kind !== 'link') return origin
  return {
    kind: 'link',
    host: origin.host,
    ...(origin.via && { via: origin.via }),
  }
}

/** "Comes with Flare", "From raw.githubusercontent.com", "Edited here, based on 1.2.0 from Flare". */
export function originWords(origin: OriginView): string {
  switch (origin.kind) {
    case 'example':
      return 'Comes with Flare'
    case 'link':
      return origin.via
        ? `From ${origin.host} via ${origin.via}`
        : `From ${origin.host}`
    case 'file':
      return origin.name ? `From a file, ${origin.name}` : 'From a file'
    case 'editor':
      return 'Written here'
    case 'agent':
      return `Written by ${agentWords(origin.by, origin.via)}`
    case 'suggested':
      return `Suggested by ${origin.by}`
    case 'edited':
      return `Edited here, based on ${origin.version} from ${origin.from}`
  }
}

/** "Alex Morgan’s agent (Claude Code)". */
export function agentWords(by: string, via?: string | null) {
  return via ? `${by}’s agent (${via})` : `${by}’s agent`
}

/** Whether Flare can look for a newer version of it. */
export function updatable(origin: OriginView) {
  return origin.kind === 'example' || origin.kind === 'link'
}
