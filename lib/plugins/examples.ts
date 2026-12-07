import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

import { type ReadPlugin, readPlugin } from './manifest'

/**
 * The plugins that ship with Flare, in `lib/plugins/examples`. They are the
 * handbook's examples and the tests' fixtures too, and each is checked
 * against the `flare-plugin` types.
 */
export const EXAMPLES = [
  'sort-screenshots',
  'block-file-types',
  'post-to-discord',
  'copy-as-markdown',
] as const
export type ExampleKey = (typeof EXAMPLES)[number]

export function isExample(key: unknown): key is ExampleKey {
  return (EXAMPLES as readonly unknown[]).includes(key)
}

export interface Example {
  key: ExampleKey
  source: string
  sourceHash: string
  read: ReadPlugin
}

export function hashSource(source: string) {
  return createHash('sha256').update(source).digest('hex')
}

const cache = new Map<ExampleKey, Example>()

export async function readExample(key: ExampleKey): Promise<Example> {
  const cached = cache.get(key)
  if (cached) return cached
  const source = await readFile(
    join(
      /* turbopackIgnore: true */ process.cwd(),
      'lib',
      'plugins',
      'examples',
      `${key}.ts`
    ),
    'utf8'
  )
  const example = {
    key,
    source,
    sourceHash: hashSource(source),
    read: readPlugin(source),
  }
  cache.set(key, example)
  return example
}

export function listExamples() {
  return Promise.all(EXAMPLES.map(readExample))
}
