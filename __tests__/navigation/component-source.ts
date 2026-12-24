import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

/** The source of every component, as one text. */
export const componentSource = readdirSync('components', {
  recursive: true,
  encoding: 'utf8',
})
  .filter((name) => name.endsWith('.tsx'))
  .map((name) => readFileSync(join('components', name), 'utf8'))
  .join('\n')
