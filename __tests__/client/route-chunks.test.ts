import { DashboardRolesPage, SetupPage } from '@/client/pages/routes'
import { expect, it, vi } from 'vitest'

// The page itself becomes the function that loads it.
vi.mock('react', async (original) => ({
  ...(await original<typeof import('react')>()),
  lazy: (load: () => Promise<unknown>) => load,
}))

const setup = vi.hoisted(() => ({ online: false }))
vi.mock('@/client/pages/dashboard-roles', () => ({ default: () => null }))
vi.mock('@/client/pages/setup', () => {
  if (!setup.online) throw new Error('offline')
  return { default: () => null }
})

type Load = () => Promise<unknown>

it('keeps the code of a page, so React finds it loaded', async () => {
  const load = DashboardRolesPage as unknown as Load
  const first = load()
  await first
  expect(load()).toBe(first)
})

it('asks again for code that failed to load', async () => {
  const load = SetupPage as unknown as Load
  await expect(load()).rejects.toThrow()
  setup.online = true
  await expect(load()).resolves.toHaveProperty('default')
})
