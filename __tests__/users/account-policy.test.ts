import { UpdateProfileSchema } from '@/types/dto/profile'
import { UserSchema } from '@/types/dto/user'
import { describe, expect, it } from 'vitest'

import { setupAdminSchema } from '@/lib/setup/schema'
import {
  accountNameSchema,
  accountPasswordSchema,
} from '@/lib/users/account-policy'

const admin = {
  name: 'admin',
  email: 'admin@example.test',
  password: 'long-enough-password',
}

function firstError(result: {
  success: boolean
  error?: { issues: { message: string }[] }
}) {
  return result.success ? null : result.error!.issues[0].message
}

describe('account names', () => {
  it('accept any name an earlier version saved, and refuse only an empty one', () => {
    // Setup saved one-character names; registration and Users saved
    // untrimmed names of two characters, spaces included.
    for (const name of ['a', 'Al', '  ', ' Bob '])
      expect(accountNameSchema.safeParse(name).success).toBe(true)
    expect(firstError(accountNameSchema.safeParse(''))).toBe(
      'Username is required'
    )
  })

  it('let a later edit keep the name setup gave the first administrator', () => {
    const { name } = setupAdminSchema.parse({ ...admin, name: ' A ' })
    expect(name).toBe('A')
    expect(UserSchema.partial().safeParse({ id: 'admin', name }).success).toBe(
      true
    )
    expect(UpdateProfileSchema.safeParse({ name }).success).toBe(true)
  })
})

describe('account passwords', () => {
  it.each([
    [
      'UserSchema',
      (password: string) => UserSchema.safeParse({ ...admin, password }),
    ],
    [
      'UpdateProfileSchema',
      (password: string) =>
        UpdateProfileSchema.safeParse({ newPassword: password }),
    ],
    [
      'setup',
      (password: string) => setupAdminSchema.safeParse({ ...admin, password }),
    ],
    [
      'the shared rule',
      (password: string) => accountPasswordSchema.safeParse(password),
    ],
  ])('need 8 characters and at most 72 bytes in %s', (_, parse) => {
    expect(firstError(parse('1234567'))).toBe(
      'Password must be at least 8 characters'
    )
    expect(parse('12345678').success).toBe(true)
    expect(parse('a'.repeat(72)).success).toBe(true)
    // 18 four-byte characters are exactly 72 bytes; one more is too long.
    expect(parse('🔒'.repeat(18)).success).toBe(true)
    for (const password of ['a'.repeat(73), '🔒'.repeat(19)])
      expect(firstError(parse(password))).toBe(
        'Password must use at most 72 bytes.'
      )
  })
})
