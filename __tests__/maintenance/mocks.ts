import { vi } from 'vitest'

const s3Target = (bucket: string) => ({
  provider: 's3' as const,
  bucket,
  region: 'us-east-1',
  endpoint: '',
  forcePathStyle: false,
})

export const storageTarget = (kind: 'local' | 's3', bucket: string) =>
  kind === 'local' ? { provider: 'local' as const } : s3Target(bucket)

export const instanceConfig = (provider: 'local' | 's3', bucket: string) => ({
  settings: {
    general: {
      storage: {
        provider,
        s3: { ...s3Target(bucket), accessKeyId: 'k', secretAccessKey: 's' },
      },
      ocr: { enabled: false },
      visualSearch: { enabled: false },
    },
    appearance: { favicon: null },
  },
})

/** `prisma.config` over a map of its rows. */
export const configTable = (store: Map<string, unknown>) => ({
  findUnique: vi.fn(async ({ where }: { where: { key: string } }) =>
    store.has(where.key)
      ? { key: where.key, value: store.get(where.key) }
      : null
  ),
  upsert: vi.fn(
    async (row: { where: { key: string }; update: { value: unknown } }) => {
      store.set(row.where.key, row.update.value)
    }
  ),
})
