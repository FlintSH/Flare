import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { cancelFileExpiration } from '@/lib/files/expiry'
import { HttpError } from '@/lib/http/errors'
import type { AgentPrincipal } from '@/lib/mcp/auth'
import { credentialHolds } from '@/lib/mcp/publish-check'

const {
  readConfigMock,
  connectionHoldsMock,
  lockUserRowMock,
  transactionMock,
} = vi.hoisted(() => ({
  readConfigMock: vi.fn(),
  connectionHoldsMock: vi.fn(),
  lockUserRowMock: vi.fn(),
  transactionMock: vi.fn(),
}))

vi.mock('@/lib/config', () => ({
  readConfig: readConfigMock,
  deepFreeze: <T>(v: T) => v,
  getConfig: vi.fn(),
  readSavedConfigRow: vi.fn(),
  readSavedConfigValue: vi.fn(),
  replaceSavedConfigSection: vi.fn(),
}))

vi.mock('@/lib/oauth/connections', () => ({
  connectionHolds: connectionHoldsMock,
}))

vi.mock('@/lib/database/locks', () => ({
  lockUserRow: lockUserRowMock,
  lockRoleChanges: vi.fn(),
  lockSettings: vi.fn(),
}))

vi.mock('@/lib/database/prisma', () => ({
  prisma: {
    $transaction: transactionMock,
  },
}))

const tempDirs: string[] = []
const originalTrustOidcFile =
  process.env.FLARE_EMAIL_VERIFICATION_TRUST_OIDC_FILE
const originalTrustOidc = process.env.FLARE_EMAIL_VERIFICATION_TRUST_OIDC

describe('MCP publish-check and expiry transaction guards', () => {
  afterEach(() => {
    vi.clearAllMocks()
    if (originalTrustOidcFile === undefined)
      delete process.env.FLARE_EMAIL_VERIFICATION_TRUST_OIDC_FILE
    else
      process.env.FLARE_EMAIL_VERIFICATION_TRUST_OIDC_FILE =
        originalTrustOidcFile
    if (originalTrustOidc === undefined)
      delete process.env.FLARE_EMAIL_VERIFICATION_TRUST_OIDC
    else process.env.FLARE_EMAIL_VERIFICATION_TRUST_OIDC = originalTrustOidc
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()
      if (dir) rmSync(dir, { recursive: true, force: true })
    }
  })

  it('honors FLARE_EMAIL_VERIFICATION_TRUST_OIDC_FILE in credentialHolds', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'flare-mcp-email-env-'))
    tempDirs.push(dir)
    const filePath = path.join(dir, 'trust_oidc')
    writeFileSync(filePath, 'true\n')
    delete process.env.FLARE_EMAIL_VERIFICATION_TRUST_OIDC
    process.env.FLARE_EMAIL_VERIFICATION_TRUST_OIDC_FILE = filePath

    connectionHoldsMock.mockResolvedValue(true)
    readConfigMock.mockResolvedValue({
      settings: {
        general: { mcp: { enabled: true, administration: false } },
        email: {
          enabled: true,
          verification: { mode: 'all_users', trustOidc: false },
        },
      },
    })

    const tx = {
      user: {
        findUnique: vi.fn().mockResolvedValue({
          email: 'oidc@example.com',
          emailVerified: new Date(),
          emailVerifiedFor: 'oidc@example.com',
          emailVerificationSource: 'oidc',
          emailExempt: false,
          createdAt: new Date(),
        }),
      },
    } as never

    const principal = {
      user: {
        id: 'user-oidc',
        agentConnection: { id: 'conn-1' },
      },
      credentialKey: 'conn-1',
    } as unknown as AgentPrincipal

    await expect(credentialHolds(tx, principal, ['files:write'])).resolves.toBe(
      true
    )
  })

  it('refuses cancelling an already-expired public file inside the locked transaction', async () => {
    const deleteMany = vi.fn()
    const updateMany = vi.fn()
    const fileUpdateMany = vi.fn()
    const findFirst = vi.fn().mockResolvedValue({
      id: 'file-expired',
      userId: 'user-1',
      name: 'expired.txt',
      visibility: 'PUBLIC',
      uploadOptions: {
        expiresAt: new Date(Date.now() - 60_000).toISOString(),
        expiryAction: 'SET_PRIVATE',
      },
    })

    transactionMock.mockImplementation(
      async (cb: (tx: unknown) => Promise<unknown>) =>
        cb({
          file: { findFirst, updateMany: fileUpdateMany },
          event: { deleteMany, updateMany },
        })
    )

    await expect(
      cancelFileExpiration('user-1', 'file-expired', {
        refuseExpiredPublic: true,
      })
    ).rejects.toEqual(new HttpError(403, 'This file has already expired.'))

    expect(lockUserRowMock).toHaveBeenCalledTimes(1)
    expect(findFirst).toHaveBeenCalledWith({
      where: { id: 'file-expired', userId: 'user-1' },
    })
    expect(deleteMany).not.toHaveBeenCalled()
    expect(updateMany).not.toHaveBeenCalled()
    expect(fileUpdateMany).not.toHaveBeenCalled()
  })
})
