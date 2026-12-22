import { basename, join } from 'node:path'

/**
 * The scripts that run in a process of their own, from the app's root.
 * `scripts/build-server.ts` bundles each of them next to the server.
 */
export const CHILD_SCRIPTS = [
  'lib/files/thumbnail-worker.mjs',
  'scripts/ocr/recognizer.mjs',
  'scripts/visual-search/embedder.mjs',
] as const

/** Set by the build. Running from source, it doesn't exist. */
declare const CHILD_SCRIPTS_DIR: string | undefined

/**
 * Where to start one of them. The built server uses the copies beside it,
 * which bring their packages along; from source, each runs where it is.
 */
export function childScriptPath(script: (typeof CHILD_SCRIPTS)[number]) {
  return typeof CHILD_SCRIPTS_DIR === 'undefined'
    ? join(process.cwd(), script)
    : join(process.cwd(), CHILD_SCRIPTS_DIR, basename(script))
}
