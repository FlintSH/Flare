import {
  SHARE_ISLAND_ENTRY,
  SHARE_ISLAND_EXPORTS,
} from '@/server/html/manifest'
import { join } from 'node:path'
import { type InlineConfig, build, loadConfigFromFile } from 'vite'
import { describe, expect, it } from 'vitest'

const root = join(__dirname, '../..')

/**
 * Builds the share island alone with the app's own Vite config, in memory,
 * and returns its entry chunk. `adjust` changes the config first.
 */
async function buildIsland(adjust?: (config: InlineConfig) => void) {
  const loaded = await loadConfigFromFile(
    { command: 'build', mode: 'production' },
    join(root, 'vite.config.ts'),
    root,
    'silent'
  )
  const config = loaded!.config
  config.build!.rolldownOptions!.input = {
    shareIsland: join(root, SHARE_ISLAND_ENTRY),
  }
  adjust?.(config)

  // The production build runs with NODE_ENV=production; Vitest sets `test`.
  const nodeEnv = process.env.NODE_ENV
  process.env.NODE_ENV = 'production'
  try {
    const result = await build({
      ...config,
      root,
      configFile: false,
      logLevel: 'silent',
      build: { ...config.build, write: false, emptyOutDir: false },
    })
    const outputs = Array.isArray(result) ? result : [result]
    for (const output of outputs) {
      if (!('output' in output)) continue
      for (const chunk of output.output) {
        if (chunk.type === 'chunk' && chunk.isEntry) return chunk
      }
    }
    throw new Error('The build has no entry chunk')
  } finally {
    process.env.NODE_ENV = nodeEnv
  }
}

describe('share island build', () => {
  // Extract text imports the built entry and calls its export. Vite's app
  // default dropped every entry export, so the button did nothing.
  it('keeps the exports share pages call', { timeout: 120_000 }, async () => {
    const entry = await buildIsland()
    expect(SHARE_ISLAND_EXPORTS).toContain('openOcrDialog')
    for (const name of SHARE_ISLAND_EXPORTS) {
      expect(entry.exports).toContain(name)
    }
  })

  it(
    'fails the build when the entry loses one of them',
    { timeout: 120_000 },
    async () => {
      await expect(
        buildIsland((config) => {
          config.build!.rolldownOptions!.preserveEntrySignatures = false
        })
      ).rejects.toThrow(/doesn't export openOcrDialog/)
    }
  )
})
