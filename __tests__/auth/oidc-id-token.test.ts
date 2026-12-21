import {
  type CryptoKey,
  type JWK,
  SignJWT,
  errors,
  exportJWK,
  generateKeyPair,
} from 'jose'
import { createHash } from 'node:crypto'
import { type Server, createServer } from 'node:http'
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

import {
  checkIdTokenClaims,
  createOidcJwks,
  verifyIdToken,
} from '@/lib/auth/oidc'

const CLIENT = 'flare-client'
const ACCESS_TOKEN = 'provider-access-token'

function leftHalf(algorithm: string, value: string, length?: number) {
  const digest = createHash(algorithm, length ? { outputLength: length } : {})
    .update(value)
    .digest()
  return digest.subarray(0, digest.length / 2).toString('base64url')
}

describe('checkIdTokenClaims: the checks openid-client made for next-auth', () => {
  const expected = { clientId: CLIENT, alg: 'RS256' }

  it.each([
    [
      'a nonce claim when Flare requested none',
      { nonce: 'attacker-nonce' },
      {},
      'nonce claim',
    ],
    [
      'a nonce that differs from the requested one',
      { nonce: 'other' },
      { nonce: 'requested' },
      'nonce does not match',
    ],
    [
      'a missing nonce when one was requested',
      {},
      { nonce: 'requested' },
      'nonce does not match',
    ],
    [
      'an authorized party naming another client',
      { azp: 'other-client' },
      {},
      'azp claim names another client',
    ],
    [
      'several audiences without an authorized party',
      { aud: [CLIENT, 'other-client'] },
      {},
      'several audiences',
    ],
    [
      'several audiences with another authorized party',
      { aud: [CLIENT, 'other-client'], azp: 'other-client' },
      {},
      'azp claim names another client',
    ],
    [
      'an at_hash for another access token',
      { at_hash: 'AAAAAAAAAAAAAAAAAAAAAA' },
      { accessToken: ACCESS_TOKEN },
      'at_hash',
    ],
    [
      'an at_hash that is not a string',
      { at_hash: 42 },
      { accessToken: ACCESS_TOKEN },
      'at_hash',
    ],
    [
      'an at_hash under an algorithm with no defined hash',
      { at_hash: leftHalf('shake256', ACCESS_TOKEN, 64) },
      { accessToken: ACCESS_TOKEN, alg: 'ML-DSA-65' },
      'at_hash',
    ],
  ])('refuses %s', (_case, payload, overrides, message) => {
    expect(() =>
      checkIdTokenClaims(
        { aud: CLIENT, ...payload },
        { ...expected, ...overrides }
      )
    ).toThrow(message)
  })

  it.each([
    ['no nonce, azp or at_hash', {}, {}],
    ['an empty nonce, as openid-client allowed', { nonce: '' }, {}],
    ['the requested nonce', { nonce: 'requested' }, { nonce: 'requested' }],
    ['an authorized party naming Flare', { azp: CLIENT }, {}],
    [
      'several audiences with Flare as the authorized party',
      { aud: [CLIENT, 'other-client'], azp: CLIENT },
      {},
    ],
    ['one audience in a list', { aud: [CLIENT] }, {}],
    [
      'an at_hash when the response has no access token',
      { at_hash: 'AAAAAAAAAAAAAAAAAAAAAA' },
      {},
    ],
    [
      'the RS256 at_hash of the access token',
      { at_hash: leftHalf('sha256', ACCESS_TOKEN) },
      { accessToken: ACCESS_TOKEN },
    ],
    [
      'the ES384 at_hash of the access token',
      { at_hash: leftHalf('sha384', ACCESS_TOKEN) },
      { accessToken: ACCESS_TOKEN, alg: 'ES384' },
    ],
    [
      'the PS512 at_hash of the access token',
      { at_hash: leftHalf('sha512', ACCESS_TOKEN) },
      { accessToken: ACCESS_TOKEN, alg: 'PS512' },
    ],
    [
      'the EdDSA at_hash of the access token',
      { at_hash: leftHalf('sha512', ACCESS_TOKEN) },
      { accessToken: ACCESS_TOKEN, alg: 'EdDSA' },
    ],
  ])('accepts %s', (_case, payload, overrides) => {
    expect(() =>
      checkIdTokenClaims(
        { aud: CLIENT, ...payload },
        { ...expected, ...overrides }
      )
    ).not.toThrow()
  })
})

describe('verifyIdToken', () => {
  const keys = new Map<string, { privateKey: CryptoKey; jwk: JWK }>()
  let served: JWK[] = []
  let fetches = 0
  let server: Server
  let jwksUri: string
  const issuer = 'https://idp.example.test'

  async function key(name: string, kid: string) {
    const pair = await generateKeyPair('RS256', { extractable: true })
    const jwk = {
      ...(await exportJWK(pair.publicKey)),
      kid,
      use: 'sig',
      alg: 'RS256',
    }
    keys.set(name, { privateKey: pair.privateKey, jwk })
    return jwk
  }

  function sign(name: string, claims: Record<string, unknown> = {}) {
    const entry = keys.get(name)!
    const now = Math.floor(Date.now() / 1000)
    return new SignJWT({
      iss: issuer,
      sub: 'subject-1',
      aud: CLIENT,
      iat: now,
      exp: now + 300,
      ...claims,
    })
      .setProtectedHeader({ alg: 'RS256', kid: entry.jwk.kid })
      .sign(entry.privateKey)
  }

  const verify = (
    token: string,
    jwks: ReturnType<typeof createOidcJwks>,
    clientId = CLIENT
  ) => verifyIdToken(token, jwks, { issuer, clientId })

  beforeAll(async () => {
    server = createServer((_req, res) => {
      fetches++
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ keys: served }))
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('No address')
    jwksUri = `http://127.0.0.1:${address.port}/jwks`
    await key('first', 'k1')
    await key('replacement', 'k1')
    await key('rotated', 'k2')
    await key('attacker', 'k1')
  })

  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())))

  afterEach(() => {
    vi.useRealTimers()
  })

  it('requires exp and iat as openid-client did, with its 10 second tolerance', async () => {
    served = [keys.get('first')!.jwk]
    const jwks = createOidcJwks(jwksUri)
    const now = Math.floor(Date.now() / 1000)

    await expect(verify(await sign('first'), jwks)).resolves.toMatchObject({
      payload: { sub: 'subject-1' },
      protectedHeader: { alg: 'RS256' },
    })
    for (const missing of ['exp', 'iat', 'sub', 'aud', 'iss']) {
      const token = await sign('first', { [missing]: undefined })
      await expect(verify(token, jwks)).rejects.toThrow(
        `missing required "${missing}" claim`
      )
    }
    await expect(
      verify(await sign('first', { exp: now - 12 }), jwks)
    ).rejects.toBeInstanceOf(errors.JWTExpired)
    await expect(
      verify(await sign('first', { exp: now - 5 }), jwks)
    ).resolves.toBeTruthy()
    await expect(
      verify(await sign('first', { aud: 'other-client' }), jwks)
    ).rejects.toThrow('unexpected "aud" claim value')
  })

  it('fetches the key set again when a key was replaced under the same kid, at most once per 30 seconds', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    served = [keys.get('first')!.jwk]
    fetches = 0
    const jwks = createOidcJwks(jwksUri)
    await expect(verify(await sign('first'), jwks)).resolves.toBeTruthy()
    expect(fetches).toBe(1)

    // The provider replaces the key but keeps its kid. Within the cooldown
    // the cached set stays in use, as it would for anyone hammering the route.
    served = [keys.get('replacement')!.jwk]
    const replaced = await sign('replacement')
    await expect(verify(replaced, jwks)).rejects.toBeInstanceOf(
      errors.JWSSignatureVerificationFailed
    )
    expect(fetches).toBe(1)

    // After the cooldown, one failure fetches the set once and succeeds,
    // long before jose's 10 minute cache would have expired.
    vi.setSystemTime(Date.now() + 31_000)
    await expect(verify(await sign('replacement'), jwks)).resolves.toBeTruthy()
    expect(fetches).toBe(2)

    // A forged signature never verifies; it costs at most one fetch per cooldown.
    const forged = await sign('attacker')
    await expect(verify(forged, jwks)).rejects.toBeInstanceOf(
      errors.JWSSignatureVerificationFailed
    )
    expect(fetches).toBe(2)
    vi.setSystemTime(Date.now() + 31_000)
    await expect(verify(await sign('attacker'), jwks)).rejects.toBeInstanceOf(
      errors.JWSSignatureVerificationFailed
    )
    expect(fetches).toBe(3)
  })

  it('fetches the key set again for an unknown kid outside the cooldown', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    served = [keys.get('first')!.jwk]
    fetches = 0
    const jwks = createOidcJwks(jwksUri)
    await expect(verify(await sign('first'), jwks)).resolves.toBeTruthy()

    served = [keys.get('first')!.jwk, keys.get('rotated')!.jwk]
    await expect(verify(await sign('rotated'), jwks)).rejects.toBeInstanceOf(
      errors.JWKSNoMatchingKey
    )
    expect(fetches).toBe(1)
    vi.setSystemTime(Date.now() + 31_000)
    await expect(verify(await sign('rotated'), jwks)).resolves.toBeTruthy()
    expect(fetches).toBe(2)
  })
})
