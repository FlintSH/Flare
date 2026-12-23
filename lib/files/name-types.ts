import { extname } from 'node:path'

import { mimeTypesMatch } from '@/lib/security/file-validation'

const NAMED_TYPES = new Map([
  ['.txt', 'text/plain'],
  ['.md', 'text/markdown'],
  ['.markdown', 'text/markdown'],
  ['.csv', 'text/csv'],
  ['.json', 'application/json'],
  ['.xml', 'application/xml'],
  ['.svg', 'image/svg+xml'],
  ['.html', 'text/html'],
  ['.htm', 'text/html'],
  ['.css', 'text/css'],
  ['.js', 'text/javascript'],
  ['.mjs', 'text/javascript'],
  ['.ts', 'text/plain'],
  ['.tsx', 'text/plain'],
  ['.jsx', 'text/plain'],
  ['.py', 'text/plain'],
  ['.sh', 'text/plain'],
  ['.yml', 'text/plain'],
  ['.yaml', 'text/plain'],
  ['.toml', 'text/plain'],
  ['.ini', 'text/plain'],
  ['.log', 'text/plain'],
  ['.sql', 'text/plain'],
  ['.c', 'text/plain'],
  ['.cpp', 'text/plain'],
  ['.h', 'text/plain'],
  ['.rs', 'text/plain'],
  ['.go', 'text/plain'],
])

/**
 * The type a text format's name gives it, for bytes that nobody named the
 * type of. Text can't be told apart by its bytes, as images, video, archives
 * and documents can. `detected` is what the bytes were recognized as, and a
 * name counts only where that is not another type. It can say less than the
 * name does: an SVG may be recognized as no more than XML.
 */
export function typeFromName(
  name: string,
  detected?: string | null
): string | undefined {
  const named = NAMED_TYPES.get(extname(name).toLowerCase())
  return named && (!detected || mimeTypesMatch(detected, named))
    ? named
    : undefined
}
