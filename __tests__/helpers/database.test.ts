import { afterEach, describe, expect, it, vi } from 'vitest'

import { testDatabaseUrl } from './database'

describe('the disposable database of a suite', () => {
  afterEach(() => vi.unstubAllEnvs())

  it.each([
    ['postgresql://tester@localhost/flare_test', {}, ''],
    [
      'postgres://tester:secret@127.0.0.1:55432/flare_test',
      { connection_limit: '1' },
      '?connection_limit=1',
    ],
  ])('is named after the suite: %s', (base, options, query) => {
    vi.stubEnv('FLARE_TEST_DATABASE_URL', base)
    expect(testDatabaseUrl('security', options)).toBe(
      `${base}_security${query}`
    )
  })

  it('is missing without the variable', () => {
    vi.stubEnv('FLARE_TEST_DATABASE_URL', undefined)
    expect(testDatabaseUrl('security')).toBeNull()
  })

  it.each([
    'postgresql://tester@localhost/flare',
    'postgresql://tester@localhost/flare_test_backup',
    'postgresql://tester@localhost/production?schema=flare_test',
    'postgresql://tester@remote.example/flare_test',
    'https://localhost/flare_test',
    'postgresql://tester@localhost/flare_test?schema=backup',
    'postgresql://tester@localhost/flare_test?host=remote.example',
    'postgresql://tester@localhost/flare_test#backup',
  ])('is refused for %s', (base) => {
    vi.stubEnv('FLARE_TEST_DATABASE_URL', base)
    expect(() => testDatabaseUrl('security')).toThrow('local PostgreSQL URL')
  })
})
