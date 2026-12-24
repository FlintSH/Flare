import { afterEach, expect, it, vi } from 'vitest'

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

it('prints the level, the context and the reason of a failure in development', async () => {
  vi.stubEnv('NODE_ENV', 'development')
  vi.resetModules()
  const print = vi.spyOn(console, 'log').mockImplementation(() => {})
  const { createLogger } = await import('@/lib/logger')
  const logger = createLogger('files')

  logger.warn('Slow upload', { seconds: 9 })
  logger.error('Upload failed', new Error('disk full'), { step: 'write' })
  logger.error('Upload failed', 'no space')

  const [warning, failure, text] = print.mock.calls.map(([line]) => line)
  expect(warning).toMatch(/ WARN {2}\[files\] +Slow upload \{"seconds":9\}$/)
  expect(failure).toMatch(
    / ERROR \[files\] +Upload failed \{"step":"write"\}\nError: disk full\n +at /
  )
  expect(text).toMatch(/ ERROR \[files\] +Upload failed\nno space$/)
})
