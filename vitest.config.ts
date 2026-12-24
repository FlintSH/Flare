import path from 'node:path'
import { defineConfig } from 'vitest/config'

export default defineConfig({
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
