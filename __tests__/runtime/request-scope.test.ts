import { setImmediate as nextTurn } from 'node:timers/promises'
import { describe, expect, it, vi } from 'vitest'

import {
  getRequestContext,
  getRequestHeaders,
  oncePerRequest,
  parseCookieHeader,
  withRequestContext,
  withRequestScope,
} from '@/lib/runtime/request-scope'

describe('values loaded once for a request', () => {
  it('loads a value once for every caller in the same request', async () => {
    const load = vi.fn(async () => ({ id: 'account' }))
    const seen = await withRequestScope(async () => {
      const first = oncePerRequest('account', load)
      // Later callers arrive after other work, as a route's own check does.
      await nextTurn()
      const second = oncePerRequest('account', load)
      expect(second).toBe(first)
      return [await first, await second, await oncePerRequest('account', load)]
    })
    expect(load).toHaveBeenCalledOnce()
    expect(seen[1]).toBe(seen[0])
    expect(seen[2]).toBe(seen[0])
  })

  it('keeps values with different names apart', () => {
    const load = vi.fn((name: string) => ({ name }))
    withRequestScope(() => {
      const a = oncePerRequest('account:a', () => load('a'))
      const b = oncePerRequest('account:b', () => load('b'))
      expect(a).toEqual({ name: 'a' })
      expect(b).toEqual({ name: 'b' })
      expect(oncePerRequest('account:a', () => load('again'))).toBe(a)
    })
    expect(load).toHaveBeenCalledTimes(2)
  })

  it('remembers a value that is undefined or null', () => {
    const load = vi.fn((): null | undefined => undefined)
    const missing = vi.fn(() => null)
    withRequestScope(() => {
      expect(oncePerRequest('nothing', load)).toBeUndefined()
      expect(oncePerRequest('nothing', load)).toBeUndefined()
      expect(oncePerRequest('missing', missing)).toBeNull()
      expect(oncePerRequest('missing', missing)).toBeNull()
    })
    expect(load).toHaveBeenCalledOnce()
    expect(missing).toHaveBeenCalledOnce()
  })

  it('shares nothing between requests, even while they overlap', async () => {
    let loads = 0
    const load = vi.fn(async () => ({ load: ++loads }))
    let releaseFirst!: () => void
    const firstMayFinish = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })
    const first = withRequestScope(async () => {
      const before = await oncePerRequest('account', load)
      await firstMayFinish
      // The other request loaded its own value meanwhile.
      expect(await oncePerRequest('account', load)).toBe(before)
      return before
    })
    const second = await withRequestScope(async () => {
      const value = await oncePerRequest('account', load)
      expect(await oncePerRequest('account', load)).toBe(value)
      return value
    })
    releaseFirst()
    expect(await first).toEqual({ load: 1 })
    expect(second).toEqual({ load: 2 })
    expect(load).toHaveBeenCalledTimes(2)
  })

  it('starts a request inside another one with nothing loaded', () => {
    const load = vi.fn(() => ({}))
    withRequestScope(() => {
      const outer = oncePerRequest('account', load)
      withRequestScope(() => {
        expect(oncePerRequest('account', load)).not.toBe(outer)
      })
      expect(oncePerRequest('account', load)).toBe(outer)
    })
    expect(load).toHaveBeenCalledTimes(2)
  })

  it('loads every time outside a request', async () => {
    const load = vi.fn(async () => ({}))
    const first = await oncePerRequest('account', load)
    const second = await oncePerRequest('account', load)
    expect(load).toHaveBeenCalledTimes(2)
    expect(second).not.toBe(first)
    // A request that ended left nothing behind either.
    await withRequestScope(() => oncePerRequest('account', load))
    await oncePerRequest('account', load)
    expect(load).toHaveBeenCalledTimes(4)
  })

  it('shares a load that fails with every caller in its request, and tries again in the next', async () => {
    const load = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new Error('Database unavailable'))
      .mockResolvedValue('loaded')
    await withRequestScope(async () => {
      const first = oncePerRequest('account', load)
      const second = oncePerRequest('account', load)
      expect(second).toBe(first)
      await expect(first).rejects.toThrow('Database unavailable')
      await expect(oncePerRequest('account', load)).rejects.toThrow(
        'Database unavailable'
      )
    })
    expect(load).toHaveBeenCalledOnce()
    expect(await withRequestScope(() => oncePerRequest('account', load))).toBe(
      'loaded'
    )
    expect(load).toHaveBeenCalledTimes(2)
  })
})

describe('parseCookieHeader', () => {
  it('returns an empty map for missing or blank headers', () => {
    expect(parseCookieHeader(null).size).toBe(0)
    expect(parseCookieHeader('').size).toBe(0)
    expect(parseCookieHeader('   ;  ').size).toBe(0)
  })

  it('parses standard, quoted, percent-encoded, and duplicate cookies', () => {
    const cookies = parseCookieHeader(
      'session=abc%3D123; csrf="tok%7Chash"; dup=first; dup=second; malformed; =noname; bad=%E0%A4%A'
    )
    expect(cookies.get('session')).toBe('abc=123')
    expect(cookies.get('csrf')).toBe('tok|hash')
    expect(cookies.get('dup')).toBe('first')
    expect(cookies.get('bad')).toBe('%E0%A4%A')
    expect(cookies.has('malformed')).toBe(false)
    expect(cookies.size).toBe(4)
  })
})

describe('request context ALS', () => {
  it('exposes the request and its headers inside withRequestContext', async () => {
    expect(getRequestContext()).toBeUndefined()
    expect(getRequestHeaders()).toBeUndefined()

    const request = new Request('https://flare.test/api/health', {
      headers: { 'x-test': 'yes' },
    })

    const result = await withRequestContext(request, undefined, async () => {
      await nextTurn()
      const ctx = getRequestContext()
      expect(ctx?.request).toBe(request)
      expect(getRequestHeaders()?.get('x-test')).toBe('yes')

      // A nested scope keeps the request's context.
      withRequestScope(() => {
        expect(getRequestContext()).toBe(ctx)
      })
      return 'done'
    })

    expect(result).toBe('done')
    expect(getRequestContext()).toBeUndefined()
  })
})
