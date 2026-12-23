import type { PrismaClient } from '@prisma/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { configSchema } from '@/lib/config'
import emailDefaults from '@/lib/email/defaults.json'
import { migrateConfig } from '@/lib/startup/default-config'

vi.mock('@/lib/database/prisma', () => ({ prisma: {} }))

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {})
})
afterEach(() => vi.restoreAllMocks())

function clientWith(value?: unknown) {
  const config = {
    findFirst: vi.fn(async () => (value ? { value } : null)),
    createMany: vi.fn(async (_: { data: { value: unknown } }) => {}),
    update: vi.fn(async (_: { data: { value: unknown } }) => {}),
  }
  return { client: { config } as unknown as PrismaClient, config }
}

it('stores settings the app can read on a new instance', async () => {
  const { client, config } = clientWith()
  await migrateConfig(client)
  expect(config.createMany).toHaveBeenCalledWith(
    expect.objectContaining({ skipDuplicates: true })
  )
  const { value } = config.createMany.mock.calls[0][0].data
  expect(configSchema.parse(value)).toMatchObject({
    settings: {
      email: emailDefaults,
      general: { setup: { completed: false }, storage: { provider: 'local' } },
    },
  })
  expect(config.update).not.toHaveBeenCalled()
})

it('adds the sections that settings from an old release lack', async () => {
  const { client, config } = clientWith({
    version: '1.0.0',
    settings: { general: { setup: { completed: true } }, appearance: {} },
  })
  await migrateConfig(client)
  expect(config.createMany).not.toHaveBeenCalled()
  expect(config.update.mock.lastCall?.[0].data.value).toEqual({
    version: '1.1.0',
    settings: {
      general: { setup: { completed: true }, ocr: { enabled: true } },
      appearance: {},
      email: emailDefaults,
    },
  })
})

it('leaves complete settings alone', async () => {
  const { client, config } = clientWith({
    version: '1.0.0',
    settings: { general: { ocr: { enabled: false } }, email: {} },
  })
  await migrateConfig(client)
  expect(config.createMany).not.toHaveBeenCalled()
  expect(config.update).not.toHaveBeenCalled()
})
