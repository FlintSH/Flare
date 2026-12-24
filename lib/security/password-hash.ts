import * as crypto from 'node:crypto'

const ARGON2_ALGORITHM = 'argon2id' as const
const ARGON2_VERSION = 19
const ARGON2_MEMORY_KIB = 19_456
const ARGON2_PASSES = 2
const ARGON2_PARALLELISM = 1
const ARGON2_TAG_LENGTH = 32
const ARGON2_SALT_LENGTH = 16

const SCRYPT_LOG_N = 14
const SCRYPT_N = 1 << SCRYPT_LOG_N
const SCRYPT_R = 8
const SCRYPT_P = 1
const SCRYPT_KEY_LENGTH = 32
const SCRYPT_SALT_LENGTH = 16

// Bounds when verifying stored PHC hashes so malformed strings cannot request
// excessive memory or CPU work.
const MAX_VERIFY_MEMORY_KIB = 262_144
const MAX_VERIFY_PASSES = 32
const MAX_VERIFY_PARALLELISM = 16
const MIN_SCRYPT_LOG_N = 10
const MAX_SCRYPT_LOG_N = 20
const MAX_SCRYPT_R = 16
const MAX_SCRYPT_P = 16
const MIN_SALT_LENGTH = 8
const MAX_SALT_LENGTH = 64
const MIN_TAG_LENGTH = 16
const MAX_TAG_LENGTH = 128

const BCRYPT_HASH_PATTERN =
  /^\$2[aby]\$(?:0[4-9]|[12]\d|3[01])\$[./A-Za-z0-9]{53}$/
// bcrypt reads at most 72 bytes of a password.
const BCRYPT_MAX_KEY_BYTES = 72
const ARGON2_PARAMS_PATTERN = /^m=([1-9]\d*),t=([1-9]\d*),p=([1-9]\d*)$/
const SCRYPT_PARAMS_PATTERN = /^ln=([1-9]\d*),r=([1-9]\d*),p=([1-9]\d*)$/
const PHC_BASE64_PATTERN = /^[A-Za-z0-9+/]+$/

type Argon2Fn = typeof crypto.argon2
type BunPasswordApi = typeof Bun.password

interface ParsedArgon2idHash {
  memory: number
  passes: number
  parallelism: number
  salt: Buffer
  hash: Buffer
}

interface ParsedScryptHash {
  logN: number
  r: number
  p: number
  salt: Buffer
  hash: Buffer
}

function getBunPassword(): BunPasswordApi | null {
  const bunGlobal = (globalThis as { Bun?: { password?: BunPasswordApi } }).Bun
  return bunGlobal?.password &&
    typeof bunGlobal.password.hash === 'function' &&
    typeof bunGlobal.password.verify === 'function'
    ? bunGlobal.password
    : null
}

/**
 * The bytes bcryptjs 2.4.3 used as the bcrypt key for `plain`, for verifying
 * the bcrypt hashes Flare stored before it moved to Argon2id. bcryptjs
 * encoded the string as UTF-8 and ignored every byte after the 72nd, even in
 * the middle of a character. Its encoder treats unpaired surrogates its own
 * way: it writes three bytes where TextEncoder writes U+FFFD, and it joins a
 * low surrogate with a following low surrogate. bcryptjs never finished a
 * password where such a surrogate is followed by an ordinary character or
 * ends it, so no stored hash comes from one; this encodes it and moves on.
 *
 * Bun.password.verify cannot take the string itself: it pre-hashes a
 * password over 72 bytes with SHA-512, so no bcryptjs hash would match.
 */
function legacyBcryptKey(plain: string): Uint8Array {
  const bytes: number[] = []
  for (
    let i = 0;
    i < plain.length && bytes.length < BCRYPT_MAX_KEY_BYTES;
    i++
  ) {
    let codePoint = plain.charCodeAt(i)
    if (codePoint >= 0xd800 && codePoint <= 0xdfff && i + 1 < plain.length) {
      const next = plain.charCodeAt(i + 1)
      if (next >= 0xdc00 && next <= 0xdfff) {
        codePoint = (codePoint - 0xd800) * 0x400 + next - 0xdc00 + 0x10000
        i++
      }
    }
    if (codePoint < 0x80) {
      bytes.push(codePoint)
    } else if (codePoint < 0x800) {
      bytes.push(0xc0 | ((codePoint >> 6) & 0x1f), 0x80 | (codePoint & 0x3f))
    } else if (codePoint < 0x10000) {
      bytes.push(
        0xe0 | ((codePoint >> 12) & 0x0f),
        0x80 | ((codePoint >> 6) & 0x3f),
        0x80 | (codePoint & 0x3f)
      )
    } else {
      bytes.push(
        0xf0 | ((codePoint >> 18) & 0x07),
        0x80 | ((codePoint >> 12) & 0x3f),
        0x80 | ((codePoint >> 6) & 0x3f),
        0x80 | (codePoint & 0x3f)
      )
    }
  }
  return Uint8Array.from(bytes.slice(0, BCRYPT_MAX_KEY_BYTES))
}

async function verifyBcryptNodeFallback(
  plain: string,
  storedHash: string
): Promise<boolean> {
  // Loaded dynamically only under Node.js (Vitest), where bcryptjs itself
  // checks the whole string. Production runs on Bun and passes
  // legacyBcryptKey() to Bun.password.verify, without needing bcryptjs in the
  // container image.
  const specifier = ['bcrypt', 'js'].join('')
  const mod = (await import(/* @vite-ignore */ specifier)) as {
    compare?: (data: string, encrypted: string) => Promise<boolean>
    default?: {
      compare?: (data: string, encrypted: string) => Promise<boolean>
    }
  }
  const compare = mod.compare ?? mod.default?.compare
  if (typeof compare !== 'function') return false
  return compare(plain, storedHash)
}

function getNativeArgon2(): Argon2Fn | null {
  const fn = (crypto as { argon2?: Argon2Fn }).argon2
  return typeof fn === 'function' ? fn : null
}

function encodePhcBase64(bytes: Buffer): string {
  return bytes.toString('base64').replace(/=+$/, '')
}

function decodePhcBase64(encoded: string): Buffer | null {
  if (!PHC_BASE64_PATTERN.test(encoded)) return null
  const decoded = Buffer.from(encoded, 'base64')
  if (decoded.length === 0 || encodePhcBase64(decoded) !== encoded) return null
  return decoded
}

function argon2Derive(
  argon2Fn: Argon2Fn,
  plain: string,
  salt: Buffer,
  params: {
    memory: number
    passes: number
    parallelism: number
    tagLength: number
  }
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    try {
      argon2Fn(
        ARGON2_ALGORITHM,
        {
          message: Buffer.from(plain, 'utf8'),
          nonce: salt,
          memory: params.memory,
          passes: params.passes,
          parallelism: params.parallelism,
          tagLength: params.tagLength,
        },
        (error, derivedKey) => {
          if (error) reject(error)
          else resolve(derivedKey)
        }
      )
    } catch (error) {
      reject(error)
    }
  })
}

function scryptDerive(
  plain: string,
  salt: Buffer,
  params: { N: number; r: number; p: number; keyLength: number }
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    try {
      crypto.scrypt(
        plain,
        salt,
        params.keyLength,
        {
          N: params.N,
          r: params.r,
          p: params.p,
          maxmem: Math.max(32 * 1024 * 1024, 256 * params.N * params.r),
        },
        (error, derivedKey) => {
          if (error) reject(error)
          else resolve(derivedKey)
        }
      )
    } catch (error) {
      reject(error)
    }
  })
}

function parseArgon2idHash(storedHash: string): ParsedArgon2idHash | null {
  if (typeof storedHash !== 'string' || !storedHash.startsWith('$argon2id$')) {
    return null
  }
  const parts = storedHash.split('$')
  if (
    parts.length !== 6 ||
    parts[0] !== '' ||
    parts[1] !== ARGON2_ALGORITHM ||
    parts[2] !== `v=${ARGON2_VERSION}`
  ) {
    return null
  }
  const match = ARGON2_PARAMS_PATTERN.exec(parts[3])
  if (!match) return null

  const memory = Number(match[1])
  const passes = Number(match[2])
  const parallelism = Number(match[3])
  if (
    !Number.isSafeInteger(memory) ||
    !Number.isSafeInteger(passes) ||
    !Number.isSafeInteger(parallelism) ||
    parallelism < 1 ||
    parallelism > MAX_VERIFY_PARALLELISM ||
    memory < 8 * parallelism ||
    memory > MAX_VERIFY_MEMORY_KIB ||
    passes < 1 ||
    passes > MAX_VERIFY_PASSES
  ) {
    return null
  }

  const salt = decodePhcBase64(parts[4])
  const hash = decodePhcBase64(parts[5])
  if (
    !salt ||
    !hash ||
    salt.length < MIN_SALT_LENGTH ||
    salt.length > MAX_SALT_LENGTH ||
    hash.length < MIN_TAG_LENGTH ||
    hash.length > MAX_TAG_LENGTH
  ) {
    return null
  }

  return { memory, passes, parallelism, salt, hash }
}

function parseScryptHash(storedHash: string): ParsedScryptHash | null {
  if (typeof storedHash !== 'string' || !storedHash.startsWith('$scrypt$')) {
    return null
  }
  const parts = storedHash.split('$')
  if (parts.length !== 5 || parts[0] !== '' || parts[1] !== 'scrypt') {
    return null
  }
  const match = SCRYPT_PARAMS_PATTERN.exec(parts[2])
  if (!match) return null

  const logN = Number(match[1])
  const r = Number(match[2])
  const p = Number(match[3])
  if (
    !Number.isSafeInteger(logN) ||
    !Number.isSafeInteger(r) ||
    !Number.isSafeInteger(p) ||
    logN < MIN_SCRYPT_LOG_N ||
    logN > MAX_SCRYPT_LOG_N ||
    r < 1 ||
    r > MAX_SCRYPT_R ||
    p < 1 ||
    p > MAX_SCRYPT_P
  ) {
    return null
  }

  const salt = decodePhcBase64(parts[3])
  const hash = decodePhcBase64(parts[4])
  if (
    !salt ||
    !hash ||
    salt.length < MIN_SALT_LENGTH ||
    salt.length > MAX_SALT_LENGTH ||
    hash.length < MIN_TAG_LENGTH ||
    hash.length > MAX_TAG_LENGTH
  ) {
    return null
  }

  return { logN, r, p, salt, hash }
}

function isBcryptHash(value: string): boolean {
  return typeof value === 'string' && BCRYPT_HASH_PATTERN.test(value)
}

/**
 * Hashes a password with Node's built-in async `scrypt` on the libuv thread
 * pool. Used automatically when running on Node.js runtimes without
 * `crypto.argon2` (for example Node 22).
 */
export async function hashPasswordScrypt(plain: string): Promise<string> {
  const salt = crypto.randomBytes(SCRYPT_SALT_LENGTH)
  const derived = await scryptDerive(plain, salt, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
    keyLength: SCRYPT_KEY_LENGTH,
  })
  return `$scrypt$ln=${SCRYPT_LOG_N},r=${SCRYPT_R},p=${SCRYPT_P}$${encodePhcBase64(salt)}$${encodePhcBase64(derived)}`
}

/**
 * Hashes a password with Argon2id (OWASP interactive parameters: 19 MiB memory,
 * 2 passes, parallelism 1, 32-byte tag) in standard PHC string format. Uses
 * native `Bun.password.hash` on Bun, falling back to Node's built-in async
 * `crypto.argon2` (Node 24.7+) or async `crypto.scrypt` (Node 22). Hash
 * before a transaction, so that no lock waits for it.
 */
export async function hashPassword(plain: string): Promise<string> {
  const bunPassword = getBunPassword()
  if (bunPassword) {
    return bunPassword.hash(plain, {
      algorithm: ARGON2_ALGORITHM,
      memoryCost: ARGON2_MEMORY_KIB,
      timeCost: ARGON2_PASSES,
    })
  }
  const argon2Fn = getNativeArgon2()
  if (!argon2Fn) return hashPasswordScrypt(plain)
  const salt = crypto.randomBytes(ARGON2_SALT_LENGTH)
  const derived = await argon2Derive(argon2Fn, plain, salt, {
    memory: ARGON2_MEMORY_KIB,
    passes: ARGON2_PASSES,
    parallelism: ARGON2_PARALLELISM,
    tagLength: ARGON2_TAG_LENGTH,
  })
  return `$${ARGON2_ALGORITHM}$v=${ARGON2_VERSION}$m=${ARGON2_MEMORY_KIB},t=${ARGON2_PASSES},p=${ARGON2_PARALLELISM}$${encodePhcBase64(salt)}$${encodePhcBase64(derived)}`
}

/**
 * Verifies a plaintext password against an Argon2id PHC hash, a native scrypt
 * PHC hash (using constant-time comparison), or a legacy `$2a$`/`$2b$`/`$2y$`
 * bcrypt hash, which checks only the first 72 bytes, as bcryptjs did.
 * Malformed or empty stored values always return `false`.
 */
export async function verifyPassword(
  plain: string,
  storedHash: string
): Promise<boolean> {
  if (
    typeof plain !== 'string' ||
    typeof storedHash !== 'string' ||
    storedHash.length === 0
  ) {
    return false
  }

  const bunPassword = getBunPassword()

  if (storedHash.startsWith('$argon2id$')) {
    const parsed = parseArgon2idHash(storedHash)
    if (!parsed) return false
    if (bunPassword) {
      try {
        return await bunPassword.verify(plain, storedHash)
      } catch {
        return false
      }
    }
    const argon2Fn = getNativeArgon2()
    if (!argon2Fn) return false
    try {
      const derived = await argon2Derive(argon2Fn, plain, parsed.salt, {
        memory: parsed.memory,
        passes: parsed.passes,
        parallelism: parsed.parallelism,
        tagLength: parsed.hash.length,
      })
      return (
        derived.length === parsed.hash.length &&
        crypto.timingSafeEqual(derived, parsed.hash)
      )
    } catch {
      return false
    }
  }

  if (storedHash.startsWith('$scrypt$')) {
    const parsed = parseScryptHash(storedHash)
    if (!parsed) return false
    try {
      const derived = await scryptDerive(plain, parsed.salt, {
        N: 1 << parsed.logN,
        r: parsed.r,
        p: parsed.p,
        keyLength: parsed.hash.length,
      })
      return (
        derived.length === parsed.hash.length &&
        crypto.timingSafeEqual(derived, parsed.hash)
      )
    } catch {
      return false
    }
  }

  if (isBcryptHash(storedHash)) {
    try {
      if (bunPassword) {
        return await bunPassword.verify(legacyBcryptKey(plain), storedHash)
      }
      return await verifyBcryptNodeFallback(plain, storedHash)
    } catch {
      return false
    }
  }

  return false
}

/**
 * Reports whether a stored password hash should be transparently upgraded to
 * the runtime's preferred hash format (legacy bcrypt hashes on every runtime,
 * weaker parameters, or scrypt hashes once running on Bun or Node 24.7+ with
 * Argon2id).
 */
export function needsPasswordRehash(storedHash: string): boolean {
  if (typeof storedHash !== 'string' || storedHash.length === 0) return false
  if (isBcryptHash(storedHash)) return true
  const hasArgon2 = getBunPassword() !== null || getNativeArgon2() !== null
  const scryptParsed = parseScryptHash(storedHash)
  if (scryptParsed) {
    if (hasArgon2) return true
    return (
      scryptParsed.logN < SCRYPT_LOG_N ||
      scryptParsed.r < SCRYPT_R ||
      scryptParsed.p < SCRYPT_P ||
      scryptParsed.hash.length !== SCRYPT_KEY_LENGTH
    )
  }
  const parsed = parseArgon2idHash(storedHash)
  if (!parsed) return false
  if (!hasArgon2) return false
  return (
    parsed.memory < ARGON2_MEMORY_KIB ||
    parsed.passes < ARGON2_PASSES ||
    parsed.parallelism !== ARGON2_PARALLELISM ||
    parsed.hash.length !== ARGON2_TAG_LENGTH
  )
}

/**
 * Reports whether a stored string is already a supported password hash
 * (`$argon2id$`, `$scrypt$`, or legacy `$2a$`/`$2b$`/`$2y$` bcrypt).
 */
export function isPasswordHash(value: string): boolean {
  if (typeof value !== 'string' || value.length === 0) return false
  return (
    parseArgon2idHash(value) !== null ||
    parseScryptHash(value) !== null ||
    isBcryptHash(value)
  )
}
