import { createHmac } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  API_SCOPE_CATALOG,
  requestPermissions,
  requiredApiScope,
  scopeUsable,
} from '@/lib/integrations/bearer-routes'
import {
  WebhookTargetError,
  isPublicAddress,
  parseWebhookUrl,
  resolveWebhookTarget,
  signWebhook,
} from '@/lib/integrations/security'
import {
  createRandomApiToken,
  createWebhookSecret,
  hashApiToken,
  parseBearerToken,
  tokenAllowsRequest,
  tokenUsable,
} from '@/lib/integrations/tokens'
import type { Permission } from '@/lib/permissions/catalog'

const dns = vi.hoisted(() => ({ lookup: vi.fn() }))
vi.mock('node:dns/promises', () => dns)

afterEach(() => {
  vi.unstubAllEnvs()
  vi.clearAllMocks()
})

describe('scoped API tokens', () => {
  it('reveals a high entropy key whose persisted hash is independent of the secret', () => {
    const first = createRandomApiToken()
    const second = createRandomApiToken()
    expect(first.token).toMatch(/^flr_[\w-]{43}$/)
    expect(first.hash).toMatch(/^[a-f0-9]{64}$/)
    expect(hashApiToken(first.token)).toBe(first.hash)
    expect(first.token).not.toBe(second.token)
    expect(first.hash).not.toBe(second.hash)
  })
  it('accepts a token until it is revoked or reaches its expiry', () => {
    const now = Date.now()
    const token = (revokedAt: Date | null, expiresAt: Date | null) =>
      tokenUsable({ revokedAt, expiresAt })
    expect(token(null, null)).toBe(true)
    expect(token(null, new Date(now + 60_000))).toBe(true)
    expect(token(null, new Date(now - 1))).toBe(false)
    expect(token(new Date(now - 60_000), null)).toBe(false)
    expect(token(null, new Date('invalid'))).toBe(false)
  })
  it('parses RFC 6750 b68 bearer tokens and rejects oversized or malformed headers', () => {
    expect(parseBearerToken('Bearer flr_test-123.abc~+/=')).toBe(
      'flr_test-123.abc~+/='
    )
    expect(parseBearerToken('bearer   flr_MixedCase')).toBe('flr_MixedCase')
    const max = 'a'.repeat(256)
    expect(parseBearerToken(`Bearer ${max}`)).toBe(max)
    for (const invalid of [
      null,
      '',
      'Basic flr_test',
      'Bearer',
      'Bearer ',
      'Bearer\tflr_test',
      'Bearer flr_test trailing',
      'Bearer flr_test\u0000more',
      'Bearer flr_test\r\nX-Injected: 1',
      'Bearer flr_test\u001f',
      'Bearer ===',
      `Bearer ${'a'.repeat(257)}`,
      `Bearer ${' '.repeat(400)}flr_test`,
    ])
      expect(parseBearerToken(invalid), String(invalid)).toBeNull()
  })
  it('normalizes HTTP methods and lets HEAD match GET bearer routes', () => {
    expect(requestPermissions('head', '/api/files')).toEqual(['files.read'])
    expect(requiredApiScope('HEAD', '/api/files')).toBe('files:read')
    expect(requiredApiScope('get', '/api/urls')).toBe('urls:read')
    expect(requiredApiScope('HEAD', '/api/urls')).toBe('urls:read')
    expect(
      tokenAllowsRequest(['files:read'], {
        method: 'HEAD',
        url: 'https://flare.test/api/files',
      })
    ).toBe(true)
    expect(requestPermissions('HEAD', '/api/files/folders')).toBeNull()
    expect(
      requiredApiScope('HEAD', '/api/files/chunks/abc/complete')
    ).toBeNull()
  })
  it('mints high entropy webhook signing secrets', () => {
    const secret = createWebhookSecret()
    expect(secret).toMatch(/^whsec_[\w-]{43}$/)
    expect(createWebhookSecret()).not.toBe(secret)
  })
  it('offers a scope over REST while the owner can use at least one of its REST routes', () => {
    const usable = (granted: Permission[]) =>
      API_SCOPE_CATALOG.map(({ scope }) => scope).filter((scope) =>
        scopeUsable(scope, (permission) => granted.includes(permission))
      )
    expect(usable(['files.upload', 'files.read', 'links.read'])).toEqual([
      'files:upload',
      'files:read',
      'urls:read',
    ])
    expect(usable(['links.create'])).toEqual(['urls:write'])
    expect(usable(['links.delete'])).toEqual(['urls:write'])
    expect(usable(['tokens.manage', 'files.update', 'tags.manage'])).toEqual([])
  })
  it('allows only exact route/method combinations and never account or token management', () => {
    const allowed = (method: string, path: string, scopes = ['files:upload']) =>
      tokenAllowsRequest(scopes, { method, url: `https://flare.test${path}` })
    expect(allowed('POST', '/api/files')).toBe(true)
    expect(allowed('PUT', '/api/files/chunks/abc/part/1')).toBe(true)
    expect(allowed('POST', '/api/files/chunks/abc/complete')).toBe(true)
    expect(allowed('GET', '/api/files')).toBe(false)
    expect(allowed('POST', '/api/files', ['files:read'])).toBe(false)
    expect(allowed('GET', '/api/files', ['files:read'])).toBe(true)
    expect(allowed('GET', '/api/files/timeline', ['files:read'])).toBe(true)
    expect(allowed('GET', '/api/files/timeline', ['files:upload'])).toBe(false)
    expect(allowed('POST', '/api/files/timeline', ['files:read'])).toBe(false)
    for (const path of [
      '/api/profile',
      '/api/profile/upload-token',
      '/api/settings',
      '/api/users',
      '/api/integrations',
      '/api/files/a/password',
      '/api/files/tags',
      '/api/files/chunks/a%2fb/complete',
      '/api/files/',
    ]) {
      for (const method of ['GET', 'POST', 'PATCH', 'DELETE'])
        expect(
          allowed(method, path, [
            'files:read',
            'files:upload',
            'urls:read',
            'urls:write',
          ])
        ).toBe(false)
    }
    expect(allowed('DELETE', '/api/urls/abc', ['urls:write'])).toBe(true)
    expect(allowed('GET', '/api/urls/abc', ['urls:read'])).toBe(false)
  })
})

describe('webhook destination and signing contracts', () => {
  it('authenticates the timestamp and exact body', () => {
    const body = '{"id":"file.ready:123"}'
    const expected = createHmac('sha256', 'test-secret')
      .update(`123.${body}`)
      .digest('hex')
    expect(signWebhook('test-secret', '123', body)).toBe(`v1=${expected}`)
    expect(signWebhook('test-secret', '124', body)).not.toBe(`v1=${expected}`)
    expect(signWebhook('test-secret', '123', body + ' ')).not.toBe(
      `v1=${expected}`
    )
  })
  it('rejects private, loopback, mapped and transition addresses', () => {
    for (const address of [
      '127.0.0.1',
      '0.0.0.0',
      '10.2.3.4',
      '100.64.0.1',
      '169.254.169.254',
      '172.16.0.1',
      '192.0.0.1',
      '192.0.2.1',
      '192.168.1.1',
      '198.18.0.1',
      '224.0.0.1',
      '::1',
      '::',
      '::ffff:127.0.0.1',
      '::ffff:7f00:1',
      'fe80::1',
      'fc00::1',
      '2001::1',
      '2001:0db8::1',
      '2002:7f00:1::',
      '3fff::1',
      '3fff:0fff:ffff::1',
    ])
      expect(isPublicAddress(address), address).toBe(false)
    expect(isPublicAddress('8.8.8.8')).toBe(true)
    expect(isPublicAddress('192.0.1.1')).toBe(true)
    expect(isPublicAddress('192.0.64.1')).toBe(true)
    expect(isPublicAddress('2606:4700:4700::1111')).toBe(true)
    expect(isPublicAddress('3fff:1000::1')).toBe(true)
  })
  it('returns all validated DNS addresses for dual-stack fallback', async () => {
    vi.stubEnv('FLARE_WEBHOOK_ALLOW_PRIVATE_NETWORK', '')
    const resolved = [
      { address: '2606:4700:4700::1111', family: 6 },
      { address: '1.1.1.1', family: 4 },
    ]
    dns.lookup.mockResolvedValue(resolved)
    await expect(
      resolveWebhookTarget('https://example.com/hook')
    ).resolves.toMatchObject({
      address: resolved[0],
      addresses: resolved,
    })
  })
  it('requires explicit operator opt-in for HTTP or internal DNS answers', async () => {
    vi.stubEnv('FLARE_WEBHOOK_ALLOW_PRIVATE_NETWORK', '')
    expect(() => parseWebhookUrl('http://localhost:8080/hook')).toThrow('HTTPS')
    expect(() => parseWebhookUrl('https://user:pass@example.com/hook')).toThrow(
      'credentials'
    )
    expect(() => parseWebhookUrl('https://example.com/hook#fragment')).toThrow(
      'fragments'
    )
    dns.lookup.mockResolvedValue([
      { address: '8.8.8.8', family: 4 },
      { address: '127.0.0.1', family: 4 },
    ])
    await expect(
      resolveWebhookTarget('https://example.com/hook')
    ).rejects.toThrow('public IP')
    vi.stubEnv('FLARE_WEBHOOK_ALLOW_PRIVATE_NETWORK', 'true')
    await expect(
      resolveWebhookTarget('http://localhost/hook')
    ).resolves.toMatchObject({ address: { address: '8.8.8.8' } })
  })
  it('rechecks DNS for every delivery', async () => {
    vi.stubEnv('FLARE_WEBHOOK_ALLOW_PRIVATE_NETWORK', '')
    dns.lookup
      .mockResolvedValueOnce([{ address: '8.8.8.8', family: 4 }])
      .mockResolvedValueOnce([{ address: '10.0.0.1', family: 4 }])
    await expect(
      resolveWebhookTarget('https://example.com')
    ).resolves.toBeDefined()
    await expect(resolveWebhookTarget('https://example.com')).rejects.toThrow(
      'public IP'
    )
    expect(dns.lookup).toHaveBeenCalledTimes(2)
  })
  it('refuses an unusable destination with a 400 for the person adding it', async () => {
    vi.stubEnv('FLARE_WEBHOOK_ALLOW_PRIVATE_NETWORK', '')
    expect(() => parseWebhookUrl('not a url')).toThrow(WebhookTargetError)
    dns.lookup.mockResolvedValue([{ address: '10.0.0.1', family: 4 }])
    await expect(
      resolveWebhookTarget('https://example.com/hook')
    ).rejects.toMatchObject({ status: 400 })
    // A name that doesn't resolve is said plainly, without the lookup's own
    // error text.
    dns.lookup.mockRejectedValue(
      Object.assign(new Error('getaddrinfo ENOTFOUND hooks.invalid'), {
        code: 'ENOTFOUND',
      })
    )
    const missing = await resolveWebhookTarget(
      'https://hooks.invalid/hook'
    ).catch((error: unknown) => error)
    expect(missing).toBeInstanceOf(WebhookTargetError)
    expect(missing).toMatchObject({
      status: 400,
      message: 'Flare could not reach that address.',
    })
  })
})
