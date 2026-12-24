import { compare } from 'bcryptjs'
import { type Argon2Parameters, argon2, randomBytes } from 'node:crypto'
import { promisify } from 'node:util'

const ARGON2ID_HASH = /^\$argon2id\$v=19\$m=(\d+),t=(\d+),p=1\$(.+)\$(.+)$/

const derive = promisify(argon2)
const base64 = (bytes: Buffer) => bytes.toString('base64').replace(/=+$/, '')

function argon2id(
  message: string | Uint8Array,
  nonce: Buffer,
  memory: number,
  passes: number
) {
  const options: Argon2Parameters = {
    message,
    nonce,
    memory,
    passes,
    parallelism: 1,
    tagLength: 32,
  }
  return derive('argon2id', options)
}

/** Stands in for `Bun.password.hash` when Vitest runs on Node.js. */
export async function hash(
  password: string,
  { memoryCost, timeCost }: { memoryCost: number; timeCost: number }
): Promise<string> {
  const salt = randomBytes(32)
  const key = await argon2id(password, salt, memoryCost, timeCost)
  return `$argon2id$v=19$m=${memoryCost},t=${timeCost},p=1$${base64(salt)}$${base64(key)}`
}

/** Stands in for `Bun.password.verify`; bcrypt passwords must be whole UTF-8. */
export async function verify(
  password: string | Uint8Array,
  stored: string
): Promise<boolean> {
  if (stored.startsWith('$2')) {
    return compare(Buffer.from(password).toString(), stored)
  }
  const match = ARGON2ID_HASH.exec(stored)
  if (!match) throw new Error('Unsupported password hash')
  const [, memory, passes, salt, key] = match
  const derived = await argon2id(
    password,
    Buffer.from(salt, 'base64'),
    Number(memory),
    Number(passes)
  )
  return base64(derived) === key
}
