import { spawnSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'

import {
  EXPECTED_LEGACY_BCRYPT_RESULTS,
  legacyBcryptResults,
} from '../fixtures/legacy-bcrypt'

// Flare verifies bcrypt hashes with Bun.password in production, and Bun
// treats a password over 72 bytes differently from bcryptjs, which Vitest
// falls back to under Node.js. So these checks always run on Bun: in this
// process when Vitest runs on Bun, otherwise in a bun child process.
const CHILD_SCRIPT = `
import { legacyBcryptResults } from './__tests__/fixtures/legacy-bcrypt.ts'
console.log(JSON.stringify(await legacyBcryptResults()))
`

function resultsOnBun(): Promise<Record<string, boolean>> {
  if (typeof Bun !== 'undefined') return legacyBcryptResults()
  const child = spawnSync('bun', ['-e', CHILD_SCRIPT], {
    cwd: process.cwd(),
    encoding: 'utf8',
    timeout: 60_000,
  })
  if (child.status !== 0) {
    throw new Error(
      `bun exited with ${child.status ?? child.signal}: ${child.stderr || child.stdout}`
    )
  }
  const lastLine = child.stdout.trim().split('\n').at(-1) ?? ''
  return Promise.resolve(JSON.parse(lastLine) as Record<string, boolean>)
}

describe('legacy bcrypt hashes on Bun', () => {
  it('verify by the first 72 bytes as bcryptjs did, then upgrade to Argon2id of the whole password', async () => {
    expect(await resultsOnBun()).toEqual(EXPECTED_LEGACY_BCRYPT_RESULTS)
  }, 60_000)
})
