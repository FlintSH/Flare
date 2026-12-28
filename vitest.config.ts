import path from 'node:path'
import { defineConfig } from 'vitest/config'
import { BaseSequencer, type TestSpecification } from 'vitest/node'

// Without cached timings Vitest runs large files first. These small suites
// wait on real Bun timeouts, so start their clocks alongside the large ones.
const waitForBun = new Set([
  path.resolve(__dirname, '__tests__/server/connections.test.ts'),
  path.resolve(__dirname, '__tests__/server/entry.test.ts'),
  path.resolve(__dirname, '__tests__/database/direct-pool-runtime.test.ts'),
])

class FlareSequencer extends BaseSequencer {
  async sort(files: TestSpecification[]) {
    const sorted = await super.sort(files)
    return sorted.sort(
      (a, b) =>
        Number(waitForBun.has(b.moduleId)) - Number(waitForBun.has(a.moduleId))
    )
  }
}

export default defineConfig({
  plugins: [
    {
      name: 'flare-test-workers',
      configureVitest({ vitest: { config } }) {
        // Respect an explicit shuffle or a custom sequencer.
        if (config.sequence.sequencer === BaseSequencer)
          config.sequence.sequencer = FlareSequencer

        // Forks can reuse compiled dependencies without sharing module state.
        // Keep V8 coverage precise when collecting it.
        if (
          config.cache &&
          !process.versions.bun &&
          !config.coverage.enabled &&
          !process.env.NODE_V8_COVERAGE &&
          !process.env.NODE_COMPILE_CACHE
        ) {
          config.env = {
            ...config.env,
            NODE_COMPILE_CACHE: path.join(config.cache.dir, 'node-compile'),
          }
        }
      },
    },
  ],
  oxc: {
    jsx: { runtime: 'automatic' },
  },
  resolve: {
    tsconfigPaths: true,
    alias: {
      ...(process.versions.bun
        ? {}
        : {
            '@/lib/security/bun-password': path.resolve(
              __dirname,
              '__tests__/fixtures/bun-password.ts'
            ),
          }),
      '@': path.resolve(__dirname, '.'),
    },
  },
  test: {
    environment: 'node',
    include: ['**/*.test.ts'],
    exclude: ['node_modules', 'dist', 'coverage'],
    pool: 'forks',
    // On a busy machine a test with real queries can pass the 5 s default.
    testTimeout: 30_000,
    setupFiles: ['__tests__/helpers/setup.ts'],
  },
})
