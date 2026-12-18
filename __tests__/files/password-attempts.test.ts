import { hashSync } from 'bcryptjs'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { type FileAccessInfo, checkFileAccess } from '@/lib/files/access'
import {
  FILE_PASSWORD_ATTEMPTS,
  admitFilePasswordAttempt,
  clearFilePasswordFailures,
  filePasswordBlock,
} from '@/lib/files/password-attempts'

const bcrypt = vi.hoisted(() => ({ compare: vi.fn() }))
vi.mock('bcryptjs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('bcryptjs')>()
  // bcryptjs is CommonJS; its functions may live only on the default export.
  const module = (actual as { default?: typeof actual }).default ?? actual
  bcrypt.compare.mockImplementation(module.compare)
  return {
    ...module,
    default: { ...module, compare: bcrypt.compare },
    compare: bcrypt.compare,
  }
})

const password = 'correct-horse-battery'
const passwordHash = hashSync(password, 4)
let sequence = 0

// Attempt state is process-wide, so every case uses its own file.
function protectedFile(hash = passwordHash): FileAccessInfo {
  return {
    id: `password-limit-${++sequence}`,
    visibility: 'PUBLIC',
    userId: 'owner',
    password: hash,
  }
}

const visitor = (requester: string | null = '203.0.113.7') => ({ requester })

afterEach(() => {
  vi.useRealTimers()
  bcrypt.compare.mockClear()
})

describe('file password attempt limits', () => {
  it('counts checks still in flight, so a burst cannot exceed the address limit', async () => {
    const file = protectedFile()
    for (
      let attempt = 1;
      attempt < FILE_PASSWORD_ATTEMPTS.perRequester;
      attempt++
    )
      await checkFileAccess(file, null, `wrong-${attempt}`, visitor())

    bcrypt.compare.mockClear()
    const burst = await Promise.all(
      Array.from({ length: 20 }, (_, index) =>
        checkFileAccess(file, null, `burst-${index}`, visitor())
      )
    )
    // One allowance was left: exactly one more password may be compared.
    expect(bcrypt.compare).toHaveBeenCalledTimes(1)
    expect(
      burst.filter(
        (result) => result.allowed === false && result.status === 401
      )
    ).toHaveLength(1)
    expect(
      burst.filter(
        (result) => result.allowed === false && result.status === 429
      )
    ).toHaveLength(19)
  })

  it('counts checks still in flight against the whole-file limit', async () => {
    const file = protectedFile()
    for (let attempt = 1; attempt < FILE_PASSWORD_ATTEMPTS.perFile; attempt++)
      await checkFileAccess(
        file,
        null,
        `spread-${attempt}`,
        visitor(`2001:db8::${attempt.toString(16)}`)
      )

    bcrypt.compare.mockClear()
    const burst = await Promise.all(
      Array.from({ length: 20 }, (_, index) =>
        checkFileAccess(
          file,
          null,
          `burst-${index}`,
          visitor(`198.51.100.${index + 1}`)
        )
      )
    )
    expect(bcrypt.compare).toHaveBeenCalledTimes(1)
    expect(
      burst.filter(
        (result) => result.allowed === false && result.status === 429
      )
    ).toHaveLength(19)
  })

  it('lets concurrent copies of one password through as a single attempt', async () => {
    const file = protectedFile()
    for (
      let attempt = 1;
      attempt < FILE_PASSWORD_ATTEMPTS.perRequester;
      attempt++
    )
      await checkFileAccess(file, null, `wrong-${attempt}`, visitor())

    // A player can request several ranges at once with the same password.
    const ranges = await Promise.all(
      Array.from({ length: 5 }, () =>
        checkFileAccess(file, null, password, visitor())
      )
    )
    expect(ranges.every((result) => result.allowed)).toBe(true)
  })

  it('clears the address failures when a remembered password is used again', async () => {
    const file = protectedFile()
    expect(
      await checkFileAccess(file, null, password, visitor())
    ).toMatchObject({ allowed: true })
    for (
      let attempt = 1;
      attempt < FILE_PASSWORD_ATTEMPTS.perRequester;
      attempt++
    )
      await checkFileAccess(file, null, `wrong-${attempt}`, visitor())

    // Served from the remembered success, without bcrypt.
    expect(
      await checkFileAccess(file, null, password, visitor())
    ).toMatchObject({ allowed: true })
    // A fresh count: the next wrong password is the first, not the tenth.
    for (
      let attempt = 1;
      attempt < FILE_PASSWORD_ATTEMPTS.perRequester;
      attempt++
    )
      expect(
        await checkFileAccess(file, null, `later-${attempt}`, visitor())
      ).toMatchObject({ reason: 'password_invalid' })
  })

  it('pauses one address after ten different wrong passwords, even for the right one', async () => {
    const file = protectedFile()
    for (
      let attempt = 1;
      attempt <= FILE_PASSWORD_ATTEMPTS.perRequester;
      attempt++
    )
      expect(
        await checkFileAccess(file, null, `wrong-${attempt}`, visitor())
      ).toMatchObject({
        allowed: false,
        reason: 'password_invalid',
        status: 401,
      })

    bcrypt.compare.mockClear()
    const paused = await checkFileAccess(file, null, password, visitor())
    expect(paused).toMatchObject({
      allowed: false,
      reason: 'password_rate_limited',
      status: 429,
    })
    expect(
      paused.allowed === false && paused.retryAfterSeconds
    ).toBeGreaterThan(14 * 60)
    // A paused check refuses before bcrypt, so it reveals nothing about guesses.
    expect(bcrypt.compare).not.toHaveBeenCalled()

    expect(
      await checkFileAccess(file, null, password, visitor('198.51.100.9'))
    ).toMatchObject({ allowed: true })
  })

  it('counts a repeated wrong password once', async () => {
    const file = protectedFile()
    for (let attempt = 0; attempt < 25; attempt++)
      expect(
        await checkFileAccess(file, null, 'same-typo', visitor())
      ).toMatchObject({ reason: 'password_invalid' })

    expect(
      await checkFileAccess(file, null, password, visitor())
    ).toMatchObject({ allowed: true })
  })

  it('counts only failures, and a correct password clears that address', async () => {
    const file = protectedFile()
    for (
      let attempt = 1;
      attempt < FILE_PASSWORD_ATTEMPTS.perRequester;
      attempt++
    )
      await checkFileAccess(file, null, `wrong-${attempt}`, visitor())
    expect(
      await checkFileAccess(file, null, password, visitor())
    ).toMatchObject({ allowed: true })
    for (
      let attempt = 1;
      attempt < FILE_PASSWORD_ATTEMPTS.perRequester;
      attempt++
    )
      expect(
        await checkFileAccess(file, null, `again-${attempt}`, visitor())
      ).toMatchObject({ reason: 'password_invalid' })
  })

  it('bounds guessing from rotating addresses with a per-file limit', async () => {
    const file = protectedFile()
    for (let attempt = 1; attempt <= FILE_PASSWORD_ATTEMPTS.perFile; attempt++)
      expect(
        await checkFileAccess(
          file,
          null,
          `rotating-${attempt}`,
          visitor(`192.0.2.${attempt}`)
        )
      ).toMatchObject({ reason: 'password_invalid' })

    expect(
      await checkFileAccess(file, null, password, visitor('198.51.100.200'))
    ).toMatchObject({ reason: 'password_rate_limited', status: 429 })
  })

  it('applies only the per-file limit when the client address is unknown', async () => {
    const file = protectedFile()
    for (let attempt = 1; attempt <= 20; attempt++)
      expect(
        await checkFileAccess(file, null, `unknown-${attempt}`, visitor(null))
      ).toMatchObject({ reason: 'password_invalid' })
    expect(await checkFileAccess(file, null, password, {})).toMatchObject({
      allowed: true,
    })
  })

  it('accepts passwords again after the window', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-10-25T10:00:00Z'))
    const file = protectedFile()
    for (
      let attempt = 1;
      attempt <= FILE_PASSWORD_ATTEMPTS.perRequester;
      attempt++
    )
      await checkFileAccess(file, null, `wrong-${attempt}`, visitor())
    expect(
      await checkFileAccess(file, null, password, visitor())
    ).toMatchObject({ status: 429 })

    vi.setSystemTime(
      new Date(
        Date.parse('2026-10-25T10:00:00Z') + FILE_PASSWORD_ATTEMPTS.windowMs
      )
    )
    expect(
      await checkFileAccess(file, null, password, visitor())
    ).toMatchObject({ allowed: true })
  })

  it('never limits the owner or a moderator', async () => {
    const file = protectedFile()
    for (let attempt = 1; attempt <= FILE_PASSWORD_ATTEMPTS.perFile; attempt++)
      await checkFileAccess(
        file,
        null,
        `flood-${attempt}`,
        visitor(`192.0.2.${attempt}`)
      )

    expect(
      await checkFileAccess(
        file,
        { user: { id: 'owner', permissions: ['files.read'] } },
        null,
        visitor()
      )
    ).toMatchObject({ allowed: true, isOwner: true })
    expect(
      await checkFileAccess(
        file,
        { user: { id: 'moderator', permissions: ['content.read'] } },
        null,
        visitor()
      )
    ).toMatchObject({ allowed: true, canModerate: true })
  })
  it('preserves in-flight pending attempts when another check succeeds and clears failures', () => {
    const fileId = `password-limit-${++sequence}`
    const requester = '203.0.113.88'
    const now = Date.now()
    // Fill perRequester - 1 wrong attempts.
    for (let i = 1; i < FILE_PASSWORD_ATTEMPTS.perRequester; i++) {
      const a = admitFilePasswordAttempt(fileId, requester, `w-${i}`, now)
      expect(a.admitted).toBe(true)
      if (a.admitted) a.settle(false, now)
    }
    // Start an in-flight attempt, then clear failures (e.g. concurrent correct password).
    const inflight = admitFilePasswordAttempt(
      fileId,
      requester,
      'inflight-guess',
      now
    )
    expect(inflight.admitted).toBe(true)
    clearFilePasswordFailures(fileId, requester)
    // Now start perRequester - 1 MORE distinct guesses while `inflight` is still pending:
    // together with `inflight` they reach perRequester, so one more distinct guess MUST be blocked.
    const extra: Array<{ settle(correct: boolean, at?: number): void }> = []
    for (let i = 1; i < FILE_PASSWORD_ATTEMPTS.perRequester; i++) {
      const a = admitFilePasswordAttempt(fileId, requester, `c-${i}`, now)
      expect(a.admitted).toBe(true)
      if (a.admitted) extra.push(a)
    }
    const overflow = admitFilePasswordAttempt(
      fileId,
      requester,
      'overflow-guess',
      now
    )
    expect(overflow.admitted).toBe(false)
    if (inflight.admitted) inflight.settle(false, now)
    for (const a of extra) a.settle(false, now)
  })

  it('does not let a stale attempt from an expired window decrement a fresh window pending count', () => {
    const fileId = `password-limit-${++sequence}`
    const requester = '203.0.113.89'
    const t0 = Date.now()
    const stale = admitFilePasswordAttempt(fileId, requester, 'same-guess', t0)
    expect(stale.admitted).toBe(true)

    const t1 = t0 + FILE_PASSWORD_ATTEMPTS.windowMs + 1
    // In the new window, fill perRequester distinct in-flight attempts including 'same-guess'.
    const fresh: Array<{ settle(correct: boolean, at?: number): void }> = []
    const sameInFresh = admitFilePasswordAttempt(
      fileId,
      requester,
      'same-guess',
      t1
    )
    expect(sameInFresh.admitted).toBe(true)
    if (sameInFresh.admitted) fresh.push(sameInFresh)
    for (let i = 1; i < FILE_PASSWORD_ATTEMPTS.perRequester; i++) {
      const a = admitFilePasswordAttempt(fileId, requester, `fresh-${i}`, t1)
      expect(a.admitted).toBe(true)
      if (a.admitted) fresh.push(a)
    }
    // Stale attempt settles as correct/wrong without decrementing fresh bucket's pending for 'same-guess'.
    if (stale.admitted) stale.settle(false, t1)
    // Fresh bucket still has all perRequester pending slots full.
    const overflow = admitFilePasswordAttempt(fileId, requester, 'extra', t1)
    expect(overflow.admitted).toBe(false)
    for (const a of fresh) a.settle(false, t1)
  })
})

describe('verified file password cache', () => {
  it('skips bcrypt for repeated requests with the correct password', async () => {
    const file = protectedFile()
    for (let request = 0; request < 5; request++)
      expect(
        await checkFileAccess(file, null, password, visitor())
      ).toMatchObject({ allowed: true })
    expect(bcrypt.compare).toHaveBeenCalledTimes(1)
  })

  it('stops matching when the file password changes', async () => {
    const file = protectedFile()
    expect(
      await checkFileAccess(file, null, password, visitor())
    ).toMatchObject({ allowed: true })

    const changed = { ...file, password: hashSync('a-new-password-2026', 4) }
    expect(
      await checkFileAccess(changed, null, password, visitor())
    ).toMatchObject({ reason: 'password_invalid' })
    expect(
      await checkFileAccess(changed, null, 'a-new-password-2026', visitor())
    ).toMatchObject({ allowed: true })
    expect(bcrypt.compare).toHaveBeenCalledTimes(3)
  })

  it('lets a viewer who already unlocked the file keep reading while it is paused', async () => {
    const file = protectedFile()
    expect(
      await checkFileAccess(file, null, password, visitor('198.51.100.30'))
    ).toMatchObject({ allowed: true })
    for (let attempt = 1; attempt <= FILE_PASSWORD_ATTEMPTS.perFile; attempt++)
      await checkFileAccess(
        file,
        null,
        `flood-${attempt}`,
        visitor(`192.0.2.${attempt}`)
      )

    expect(
      await checkFileAccess(file, null, password, visitor('198.51.100.30'))
    ).toMatchObject({ allowed: true })
  })

  it('does not let other addresses use a remembered unlock during a pause', async () => {
    const file = protectedFile()
    expect(
      await checkFileAccess(file, null, password, visitor('198.51.100.40'))
    ).toMatchObject({ allowed: true })
    for (let attempt = 1; attempt <= FILE_PASSWORD_ATTEMPTS.perFile; attempt++)
      await checkFileAccess(
        file,
        null,
        `flood-${attempt}`,
        visitor(`192.0.2.${attempt}`)
      )

    // Guessing the right password from a new address is still refused, so the
    // remembered unlock cannot answer guesses while checks are paused.
    expect(
      await checkFileAccess(file, null, password, visitor('192.0.2.250'))
    ).toMatchObject({ reason: 'password_rate_limited', status: 429 })
    expect(
      await checkFileAccess(file, null, password, visitor(null))
    ).toMatchObject({ reason: 'password_rate_limited', status: 429 })
  })
})

// These fill the shared tables, so they stay at the end of the file.
describe('attempt table capacity', () => {
  function wrongGuess(
    fileId: string,
    requester: string | null,
    attempt: string,
    now = Date.now()
  ) {
    const admission = admitFilePasswordAttempt(fileId, requester, attempt, now)
    if (admission.admitted) admission.settle(false)
    return admission
  }

  it('keeps a file count while rotating addresses fill the address table', () => {
    const fileId = `password-limit-${++sequence}`
    for (let i = 0; i < FILE_PASSWORD_ATTEMPTS.perFile - 1; i++)
      wrongGuess(fileId, `198.51.100.${i}`, `guess-${i}`)
    // Repeating a counted guess from new addresses adds address counters
    // without adding to the file's count, until the address table is full.
    for (let i = 0; i < 10_050; i++)
      wrongGuess(fileId, `rotating-${i}`, 'guess-0')
    wrongGuess(fileId, 'rotating-last', 'guess-new')
    expect(filePasswordBlock(fileId, '192.0.2.1')).not.toBeNull()
  })

  it('pauses checks for another file rather than forget a live count', () => {
    // An hour on, every counter from the earlier cases has expired.
    const later = Date.now() + 60 * 60_000
    for (let i = 0; i < 10_000; i++)
      expect(wrongGuess(`capacity-${i}`, null, 'wrong', later).admitted).toBe(
        true
      )
    const refused = admitFilePasswordAttempt('capacity-new', null, 'x', later)
    expect(refused).toEqual({
      admitted: false,
      retryAfterSeconds: FILE_PASSWORD_ATTEMPTS.windowMs / 1000,
    })
    // Files already being counted keep accepting checks.
    expect(wrongGuess('capacity-0', null, 'another', later).admitted).toBe(true)
    // Once the oldest windows end, new files are counted again.
    const after = later + FILE_PASSWORD_ATTEMPTS.windowMs + 1
    expect(wrongGuess('capacity-new', null, 'x', after).admitted).toBe(true)
  })
})
