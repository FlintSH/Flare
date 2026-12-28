import {
  createCipheriv,
  createDecipheriv,
  hkdfSync,
  randomBytes,
} from 'node:crypto'
import { readFileSync } from 'node:fs'

const PREFIX = 'flare-email:v1:'

/** Reads an environment variable or its `*_FILE` companion, refusing when both are set. */
export function readEnvOrFile(
  name: string,
  env: Record<string, string | undefined> = process.env
): string | undefined {
  const value = env[name]
  const file = env[`${name}_FILE`]
  if (!file) return value
  if (value !== undefined)
    throw new Error(`Set only one of ${name} and ${name}_FILE.`)
  try {
    return readFileSync(file, 'utf8').trimEnd()
  } catch (cause) {
    throw new Error(`Could not read ${name}_FILE.`, { cause })
  }
}

function keySecret(): string {
  const secret =
    readEnvOrFile('FLARE_EMAIL_ENCRYPTION_KEY') || process.env.NEXTAUTH_SECRET
  if (!secret || secret.length < 32) {
    throw new Error(
      'Email encryption requires FLARE_EMAIL_ENCRYPTION_KEY or NEXTAUTH_SECRET with at least 32 characters.'
    )
  }
  return secret
}

const encryptionKey = (purpose: string) =>
  Buffer.from(
    hkdfSync('sha256', keySecret(), 'flare-email-encryption-v1', purpose, 32)
  )

export const assertEmailEncryptionKey = (): void => void keySecret()

export const isEncryptedSecret = (value: string) => value.startsWith(PREFIX)

/** Random nonces and purpose-specific keys keep a value from decrypting under another purpose. */
export function encryptSecret(value: string, purpose: string): string {
  const nonce = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', encryptionKey(purpose), nonce)
  cipher.setAAD(Buffer.from(PREFIX + purpose))
  const ciphertext = Buffer.concat([
    cipher.update(value, 'utf8'),
    cipher.final(),
  ])
  return (
    PREFIX +
    Buffer.concat([nonce, cipher.getAuthTag(), ciphertext]).toString(
      'base64url'
    )
  )
}

export function decryptSecret(value: string, purpose: string): string {
  if (!isEncryptedSecret(value))
    throw new Error('Unrecognized encrypted email value.')
  const payload = Buffer.from(value.slice(PREFIX.length), 'base64url')
  if (payload.length < 28) throw new Error('Invalid encrypted email value.')
  try {
    const decipher = createDecipheriv(
      'aes-256-gcm',
      encryptionKey(purpose),
      payload.subarray(0, 12)
    )
    decipher.setAAD(Buffer.from(PREFIX + purpose))
    decipher.setAuthTag(payload.subarray(12, 28))
    return Buffer.concat([
      decipher.update(payload.subarray(28)),
      decipher.final(),
    ]).toString('utf8')
  } catch {
    throw new Error(
      'Unable to decrypt email data. Check the configured email encryption key.'
    )
  }
}
