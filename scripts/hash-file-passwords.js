#!/usr/bin/env node

/**
 * Hashes file passwords still stored as plaintext. scripts/start.sh runs it on
 * every start; passwords that are already hashed (Argon2id PHC or legacy
 * bcrypt) are skipped.
 */

const crypto = require('node:crypto')
const { PrismaClient } = require('@prisma/client')

const ARGON2_ALGORITHM = 'argon2id'
const ARGON2_VERSION = 19
const ARGON2_MEMORY_KIB = 19456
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

const BCRYPT_HASH_PATTERN =
  /^\$2[aby]\$(?:0[4-9]|[12]\d|3[01])\$[./A-Za-z0-9]{53}$/
const ARGON2_PARAMS_PATTERN = /^m=([1-9]\d*),t=([1-9]\d*),p=([1-9]\d*)$/
const SCRYPT_PARAMS_PATTERN = /^ln=([1-9]\d*),r=([1-9]\d*),p=([1-9]\d*)$/
const PHC_BASE64_PATTERN = /^[A-Za-z0-9+/]+$/

function getBunPassword() {
  return typeof Bun !== 'undefined' &&
    Bun.password &&
    typeof Bun.password.hash === 'function' &&
    typeof Bun.password.verify === 'function'
    ? Bun.password
    : null
}

function hasNativeArgon2() {
  return typeof crypto.argon2 === 'function'
}

function encodePhcBase64(bytes) {
  return bytes.toString('base64').replace(/=+$/, '')
}

function decodePhcBase64(encoded) {
  if (!PHC_BASE64_PATTERN.test(encoded)) return null
  const decoded = Buffer.from(encoded, 'base64')
  if (decoded.length === 0 || encodePhcBase64(decoded) !== encoded) return null
  return decoded
}

function parseArgon2idHash(storedHash) {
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
    parallelism > 16 ||
    memory < 8 * parallelism ||
    memory > 262144 ||
    passes < 1 ||
    passes > 32
  ) {
    return null
  }

  const salt = decodePhcBase64(parts[4])
  const hash = decodePhcBase64(parts[5])
  if (
    !salt ||
    !hash ||
    salt.length < 8 ||
    salt.length > 64 ||
    hash.length < 16 ||
    hash.length > 128
  ) {
    return null
  }

  return { memory, passes, parallelism, salt, hash }
}

function parseScryptHash(storedHash) {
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
    logN < 10 ||
    logN > 20 ||
    r < 1 ||
    r > 16 ||
    p < 1 ||
    p > 16
  ) {
    return null
  }
  const salt = decodePhcBase64(parts[3])
  const hash = decodePhcBase64(parts[4])
  if (
    !salt ||
    !hash ||
    salt.length < 8 ||
    salt.length > 64 ||
    hash.length < 16 ||
    hash.length > 128
  ) {
    return null
  }
  return { logN, r, p, salt, hash }
}

function argon2Derive(plain, salt, params) {
  return new Promise((resolve, reject) => {
    try {
      crypto.argon2(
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

function scryptDerive(plain, salt, params) {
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

async function hashArgon2id(plain) {
  const bunPassword = getBunPassword()
  if (bunPassword) {
    return bunPassword.hash(plain, {
      algorithm: ARGON2_ALGORITHM,
      memoryCost: ARGON2_MEMORY_KIB,
      timeCost: ARGON2_PASSES,
    })
  }
  if (!hasNativeArgon2()) {
    const salt = crypto.randomBytes(SCRYPT_SALT_LENGTH)
    const derived = await scryptDerive(plain, salt, {
      N: SCRYPT_N,
      r: SCRYPT_R,
      p: SCRYPT_P,
      keyLength: SCRYPT_KEY_LENGTH,
    })
    return `$scrypt$ln=${SCRYPT_LOG_N},r=${SCRYPT_R},p=${SCRYPT_P}$${encodePhcBase64(salt)}$${encodePhcBase64(derived)}`
  }
  const salt = crypto.randomBytes(ARGON2_SALT_LENGTH)
  const derived = await argon2Derive(plain, salt, {
    memory: ARGON2_MEMORY_KIB,
    passes: ARGON2_PASSES,
    parallelism: ARGON2_PARALLELISM,
    tagLength: ARGON2_TAG_LENGTH,
  })
  return `$${ARGON2_ALGORITHM}$v=${ARGON2_VERSION}$m=${ARGON2_MEMORY_KIB},t=${ARGON2_PASSES},p=${ARGON2_PARALLELISM}$${encodePhcBase64(salt)}$${encodePhcBase64(derived)}`
}

async function verifyArgon2id(plain, storedHash) {
  const scryptParsed = parseScryptHash(storedHash)
  if (scryptParsed) {
    const derived = await scryptDerive(plain, scryptParsed.salt, {
      N: 1 << scryptParsed.logN,
      r: scryptParsed.r,
      p: scryptParsed.p,
      keyLength: scryptParsed.hash.length,
    })
    return (
      derived.length === scryptParsed.hash.length &&
      crypto.timingSafeEqual(derived, scryptParsed.hash)
    )
  }
  const parsed = parseArgon2idHash(storedHash)
  if (!parsed) return false
  const bunPassword = getBunPassword()
  if (bunPassword) {
    try {
      return await bunPassword.verify(plain, storedHash)
    } catch {
      return false
    }
  }
  if (!hasNativeArgon2()) return false
  const derived = await argon2Derive(plain, parsed.salt, {
    memory: parsed.memory,
    passes: parsed.passes,
    parallelism: parsed.parallelism,
    tagLength: parsed.hash.length,
  })
  return (
    derived.length === parsed.hash.length &&
    crypto.timingSafeEqual(derived, parsed.hash)
  )
}

function isPasswordHashed(password) {
  if (typeof password !== 'string' || password.length === 0) return false
  return (
    parseArgon2idHash(password) !== null ||
    parseScryptHash(password) !== null ||
    BCRYPT_HASH_PATTERN.test(password)
  )
}

async function migrateFilePasswords() {
  const prisma = new PrismaClient()
  try {
    console.log('Checking for file password migrations...')

    const filesWithPasswords = await prisma.file.findMany({
      where: {
        password: {
          not: null,
        },
      },
      select: {
        id: true,
        name: true,
        password: true,
      },
    })

    if (filesWithPasswords.length === 0) {
      console.log('No files with passwords found')
      return
    }

    let hashedCount = 0
    let skippedCount = 0
    let failedCount = 0

    for (const file of filesWithPasswords) {
      try {
        if (isPasswordHashed(file.password)) {
          skippedCount++
          continue
        }

        const hashedPassword = await hashArgon2id(file.password)

        await prisma.file.update({
          where: { id: file.id },
          data: { password: hashedPassword },
        })

        hashedCount++

        const isValid = await verifyArgon2id(file.password, hashedPassword)
        if (!isValid) {
          console.error(`Hash verification failed for file: ${file.name}`)
          failedCount++
        }
      } catch (error) {
        console.error(`Error processing file ${file.name}:`, error.message)
        failedCount++
      }
    }

    if (hashedCount > 0) {
      console.log(`Hashed ${hashedCount} file passwords`)
    }
    if (skippedCount > 0) {
      console.log(`Skipped ${skippedCount} already hashed passwords`)
    }
    // Flare checks file passwords only against password hashes, so a file left
    // unhashed can't be opened with its password until a later start hashes
    // it. One unreadable row shouldn't keep the instance from starting.
    if (failedCount > 0) {
      console.error(
        `Could not hash ${failedCount} of ${filesWithPasswords.length} file passwords`
      )
      return
    }

    console.log('File password migrations completed successfully')
  } finally {
    await prisma.$disconnect()
  }
}

module.exports = {
  isPasswordHashed,
  hashArgon2id,
  verifyArgon2id,
  migrateFilePasswords,
}

// The start scripts stop on a non-zero exit instead of starting the server.
if (require.main === module) {
  migrateFilePasswords().catch((error) => {
    console.error('Failed to migrate file passwords:', error)
    process.exitCode = 1
  })
}
