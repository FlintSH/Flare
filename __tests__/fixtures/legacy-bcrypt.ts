import {
  hashPassword,
  needsPasswordRehash,
  verifyPassword,
} from '@/lib/security/password-hash'

/**
 * Hashes that bcryptjs 2.4.3 wrote with `hashSync(password, cost)` on
 * Node.js 24. Every Flare release before the move to Argon2id stored account
 * and file passwords with it at cost 10, and bcryptjs used only the first 72
 * bytes of a password. The first four use cost 10; the rest use 4 to keep the
 * tests quick.
 */
export const LEGACY_BCRYPT = {
  '72 bytes': {
    password: `${'A'.repeat(60)}-pass-2026!!`,
    hash: '$2a$10$jbwvC2YJCyPCmRTCQKAcyOAOctS5RuRL6bJxAZtgHPFFS1Bpxv2Hq',
  },
  '73 bytes': {
    password: `${'B'.repeat(61)}-pass-2026!!`,
    hash: '$2a$10$g5dfjJKx2OjY0/ZNEb3UB.HvNrVF1wIiujgHaNAWen9wF4LnAOm62',
  },
  '100 bytes': {
    password: `${'C'.repeat(88)}-pass-2026!!`,
    hash: '$2a$10$kxK36nAvswbCM6cpFNjVAu6pQIHzY8em/12EFC4C/yeGVjjxzRAiW',
  },
  // Byte 72 falls inside a 3-byte character here too.
  '121 bytes': {
    password: `пароль-${'密码'.repeat(16)}${'é'.repeat(6)}`,
    hash: '$2a$10$gKGMXSrWZHqkR4DsTIXrtunQTRAWwIaV496ECVDf6oWuU1./KKhxy',
  },
  // bcryptjs kept two of the three bytes of 密 (e5 af 86).
  'split 3-byte character': {
    password: `${'x'.repeat(70)}密码`,
    hash: '$2a$04$wfA3ENobpzu2VLnUMc0rlui1lO9Ch8MdGbOzpIWaj8SOxPvWL3Ml.',
  },
  // bcryptjs kept the first of the four bytes of 🔑 (f0 9f 94 91).
  'split 4-byte character': {
    password: `${'y'.repeat(71)}🔑tail`,
    hash: '$2a$04$yb8Zz0CUG3rNDoMVHkkF/eH6K7yDO81wlzQnSkjlN4DSHF7NN.qkS',
  },
  'NUL inside': {
    password: 'nul\u0000inside-password',
    hash: '$2a$04$qRxAQ1Srzzv0wTNCvZJuseVbPc0oMppDgWKvoS09J1uzQTXMMD5su',
  },
  // bcryptjs encoded these as f4 90 80 80; TextEncoder writes two U+FFFD.
  'two low surrogates': {
    password: 'pw-\uDC00\uDC00-pw',
    hash: '$2a$04$eW6o2wIvZq6T/OBgeSJNXe6yfc4qLdvjXwR4WLj8rEd20snqom.HK',
  },
  // bcryptjs encoded the unpaired surrogate as ed a0 80.
  'unpaired high surrogate': {
    password: 'pw-\uD800🔑-pw',
    hash: '$2a$04$t916BJ.Ucf8K6bZx/0bbUeDJvVme2iIbnifgwWmjVtTqMY/sK58gG',
  },
} as const

type LegacyCase = keyof typeof LEGACY_BCRYPT

const LONG_CASES: LegacyCase[] = [
  '72 bytes',
  '73 bytes',
  '100 bytes',
  '121 bytes',
  'split 3-byte character',
  'split 4-byte character',
]

/** A password tried against a legacy hash, and whether bcryptjs accepted it. */
const CHECKS: Array<
  [label: string, password: string, hash: string, accepted: boolean]
> = [
  ...Object.entries(LEGACY_BCRYPT).flatMap(
    ([name, { password, hash }]): Array<[string, string, string, boolean]> => [
      [`${name}: the password`, password, hash, true],
      [
        `${name}: another first character`,
        `Z${password.slice(1)}`,
        hash,
        false,
      ],
    ]
  ),
  ...LONG_CASES.map((name): [string, string, string, boolean] => [
    `${name}: the same first 72 bytes, then more`,
    `${LEGACY_BCRYPT[name].password}-and-more`,
    LEGACY_BCRYPT[name].hash,
    true,
  ]),
  [
    'split 3-byte character: 寇 (e5 af 87) where 密 was cut',
    `${'x'.repeat(70)}寇码`,
    LEGACY_BCRYPT['split 3-byte character'].hash,
    true,
  ],
  [
    'split 3-byte character: 码 (e7 a0 81) where 密 was cut',
    `${'x'.repeat(70)}码密`,
    LEGACY_BCRYPT['split 3-byte character'].hash,
    false,
  ],
  [
    'split 4-byte character: 😀 (f0 9f 98 80) where 🔑 was cut',
    `${'y'.repeat(71)}😀`,
    LEGACY_BCRYPT['split 4-byte character'].hash,
    true,
  ],
  [
    'split 4-byte character: é (c3 a9) where 🔑 was cut',
    `${'y'.repeat(71)}é`,
    LEGACY_BCRYPT['split 4-byte character'].hash,
    false,
  ],
  [
    'two low surrogates: written as U+FFFD',
    `pw-${String.fromCharCode(0xfffd).repeat(2)}-pw`,
    LEGACY_BCRYPT['two low surrogates'].hash,
    false,
  ],
  [
    '100 bytes: stored as $2b$',
    LEGACY_BCRYPT['100 bytes'].password,
    LEGACY_BCRYPT['100 bytes'].hash.replace(/^\$2a\$/, '$2b$'),
    true,
  ],
  [
    '100 bytes: stored as $2y$',
    LEGACY_BCRYPT['100 bytes'].password,
    LEGACY_BCRYPT['100 bytes'].hash.replace(/^\$2a\$/, '$2y$'),
    true,
  ],
]

/** What `legacyBcryptResults` answers when a runtime matches bcryptjs. */
export const EXPECTED_LEGACY_BCRYPT_RESULTS: Record<string, boolean> = {
  ...Object.fromEntries(
    CHECKS.map(([label, , , accepted]) => [label, accepted])
  ),
  'upgrade: a bcrypt hash needs one': true,
  'upgrade: stored as current Argon2id': true,
  'upgrade: the whole password': true,
  'upgrade: only its first 72 bytes': false,
}

/**
 * Runs every check with this runtime's `verifyPassword`, then upgrades the
 * 100-byte password the way sign-in does: Argon2id of the whole password,
 * which then refuses its first 72 bytes alone.
 */
export async function legacyBcryptResults(): Promise<Record<string, boolean>> {
  const results: Record<string, boolean> = {}
  for (const [label, password, hash] of CHECKS) {
    results[label] = await verifyPassword(password, hash)
  }
  const { password, hash } = LEGACY_BCRYPT['100 bytes']
  const upgraded = await hashPassword(password)
  results['upgrade: a bcrypt hash needs one'] = needsPasswordRehash(hash)
  results['upgrade: stored as current Argon2id'] =
    upgraded.startsWith('$argon2id$') && !needsPasswordRehash(upgraded)
  results['upgrade: the whole password'] = await verifyPassword(
    password,
    upgraded
  )
  results['upgrade: only its first 72 bytes'] = await verifyPassword(
    password.slice(0, 72),
    upgraded
  )
  return results
}
