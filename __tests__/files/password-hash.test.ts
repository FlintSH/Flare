import { hash as bcryptHash } from 'bcryptjs'
import { describe, expect, it } from 'vitest'

import { hashFilePassword } from '@/lib/files/password-hash'
import {
  needsPasswordRehash,
  verifyPassword,
} from '@/lib/security/password-hash'

describe('stored file passwords', () => {
  it('stores an Argon2id PHC hash that verifies the password', async () => {
    const stored = await hashFilePassword('correct horse battery')
    expect(stored).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/)
    expect(needsPasswordRehash(stored!)).toBe(false)
    expect(await verifyPassword('correct horse battery', stored!)).toBe(true)
    expect(await verifyPassword('wrong horse battery', stored!)).toBe(false)
  })

  it('keeps verifying legacy bcrypt file password hashes', async () => {
    const legacy = await bcryptHash('correct horse battery', 4)
    expect(await verifyPassword('correct horse battery', legacy)).toBe(true)
    expect(await verifyPassword('wrong horse battery', legacy)).toBe(false)
  })

  it.each(['', null, undefined])('stores no password for %j', async (value) => {
    expect(await hashFilePassword(value)).toBeNull()
  })
})
