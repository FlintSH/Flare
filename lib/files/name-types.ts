import { extname } from 'node:path'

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
 * and documents can, so ask this only once those were not recognized.
 */
export function typeFromName(name: string): string | undefined {
  return NAMED_TYPES.get(extname(name).toLowerCase())
}
