import { describe, expect, it } from 'vitest'

import {
  hashPassword,
  needsPasswordRehash,
  verifyPassword,
} from '@/lib/security/password-hash'

import { LEGACY_BCRYPT, LEGACY_BCRYPT_CHECKS } from '../fixtures/legacy-bcrypt'

// Under Node.js a stand-in replaces Bun.password, which would prove nothing.
describe.skipIf(typeof Bun === 'undefined')('passwords on Bun', () => {
  it.each(LEGACY_BCRYPT_CHECKS)(
    'checks a bcryptjs hash as bcryptjs did: %s',
    async (_label, password, hash, accepted) => {
      expect(await verifyPassword(password, hash)).toBe(accepted)
    }
  )

  it('upgrades a long bcrypt password to Argon2id of the whole password', async () => {
    const { password, hash } = LEGACY_BCRYPT['100 bytes']
    expect(needsPasswordRehash(hash)).toBe(true)

    const upgraded = await hashPassword(password)
    expect(needsPasswordRehash(upgraded)).toBe(false)
    expect(await verifyPassword(password, upgraded)).toBe(true)
    expect(await verifyPassword(password.slice(0, 72), upgraded)).toBe(false)
  })

  it.each([
    '',
    'plaintext-password',
    '$argon2id$v=19$m=999999999,t=2,p=1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
    '$2b$99$' + 'a'.repeat(53),
  ])('refuses a password when the stored value is %j', async (stored) => {
    expect(await verifyPassword('plaintext-password', stored)).toBe(false)
  })
})
