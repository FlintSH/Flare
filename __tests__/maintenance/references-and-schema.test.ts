import { describe, expect, it } from 'vitest'

import {
  classifyStorageDeletionRow,
  classifyStoragePath,
  normalizeCanonicalPath,
} from '@/lib/maintenance/references'
import {
  maintenanceActionSchema,
  maintenanceScanRequestSchema,
} from '@/lib/maintenance/schema'

describe('maintenance path normalization and classification', () => {
  it('normalizes canonical paths and rejects traversal', () => {
    expect(normalizeCanonicalPath('uploads/abc/uuid/file.png')).toBe(
      'uploads/abc/uuid/file.png'
    )
    expect(normalizeCanonicalPath('/avatars/u1.jpg')).toBe(
      'uploads/avatars/u1.jpg'
    )
    expect(normalizeCanonicalPath('uploads/../etc/passwd')).toBeNull()
    expect(normalizeCanonicalPath('')).toBeNull()
  })

  it('classifies storage paths into maintenance buckets and preserves user .tmp filenames as uploads', () => {
    expect(classifyStoragePath('uploads/avatars/a1.jpg')).toEqual({
      category: 'avatar',
      prefix: 'avatars/',
    })
    expect(classifyStoragePath('uploads/favicons/v1.png')).toEqual({
      category: 'favicon',
      prefix: 'favicons/',
    })
    expect(classifyStoragePath('uploads/favicon.png')).toEqual({
      category: 'favicon',
      prefix: 'favicons/',
    })
    expect(classifyStoragePath('uploads/.exports/job1.zip')).toEqual({
      category: 'export',
      prefix: '.exports/',
    })
    // User files ending in .tmp must go through normal orphan review, not temp cleanup.
    expect(
      classifyStoragePath(
        'uploads/u1/12345678-1234-1234-1234-1234567890ab/notes.tmp'
      )
    ).toEqual({
      category: 'upload',
      prefix: 'u1/',
    })
    // Flare's own UUID-suffixed assembly temp files are classified as temp.
    expect(
      classifyStoragePath(
        'uploads/u1/12345678-1234-1234-1234-1234567890ab/pic.png.12345678-1234-1234-1234-1234567890ab.tmp'
      )
    ).toEqual({
      category: 'temp',
      prefix: 'temp (.tmp)',
    })
    expect(
      classifyStoragePath(
        'uploads/u1/12345678-1234-1234-1234-1234567890ab/pic.png'
      )
    ).toEqual({
      category: 'upload',
      prefix: 'u1/',
    })
  })

  it('matches worker reachability when classifying blocked StorageDeletion rows', () => {
    const s3Settings = {
      provider: 's3' as const,
      s3: {
        bucket: 'active-bucket',
        region: 'us-east-1',
        endpoint: '',
        accessKeyId: 'k',
        secretAccessKey: 's',
        forcePathStyle: false,
      },
      maxUploadSize: { value: 100, unit: 'MB' as const },
      quotas: { enabled: false, default: { value: 1, unit: 'GB' as const } },
      exportLifetimeHours: 24,
    }
    const staleBefore = new Date(Date.now() - 60 * 60 * 1000)
    const old = new Date(Date.now() - 2 * 60 * 60 * 1000)

    // Local deletions remain reachable even when S3 is active.
    expect(
      classifyStorageDeletionRow(
        {
          provider: 'local',
          target: { provider: 'local' },
          status: 'pending',
          writePending: false,
          createdAt: old,
        },
        s3Settings,
        staleBefore
      )
    ).toEqual({ kind: 'reachable' })

    // Status 'blocked' from #370 is always classified as blocked.
    expect(
      classifyStorageDeletionRow(
        {
          provider: 'local',
          target: { provider: 'local' },
          status: 'blocked',
          writePending: false,
          createdAt: old,
        },
        s3Settings,
        staleBefore
      )
    ).toEqual({ kind: 'blocked', reason: 'unknown_target' })

    // Different S3 bucket is unreachable -> target_changed.
    expect(
      classifyStorageDeletionRow(
        {
          provider: 's3',
          target: {
            provider: 's3',
            bucket: 'old-bucket',
            region: 'us-east-1',
            endpoint: '',
            forcePathStyle: false,
          },
          status: 'pending',
          writePending: false,
          createdAt: old,
        },
        s3Settings,
        staleBefore
      )
    ).toEqual({ kind: 'blocked', reason: 'target_changed' })

    // Stale writePending > 1h is blocked for operator release.
    expect(
      classifyStorageDeletionRow(
        {
          provider: 's3',
          target: {
            provider: 's3',
            bucket: 'active-bucket',
            region: 'us-east-1',
            endpoint: '',
            forcePathStyle: false,
          },
          status: 'pending',
          writePending: true,
          createdAt: old,
        },
        s3Settings,
        staleBefore
      )
    ).toEqual({ kind: 'blocked', reason: 'stale_write_pending' })
  })
})

describe('maintenance schemas', () => {
  it('enforces the 24-hour minimum grace window on scan requests', () => {
    expect(maintenanceScanRequestSchema.safeParse({}).success).toBe(true)
    expect(
      maintenanceScanRequestSchema.safeParse({ graceHours: 24 }).success
    ).toBe(true)
    expect(
      maintenanceScanRequestSchema.safeParse({ graceHours: 12 }).success
    ).toBe(false)
    expect(
      maintenanceScanRequestSchema.safeParse({ graceHours: 48, extra: true })
        .success
    ).toBe(false)
  })

  it('validates discriminated action payloads strictly', () => {
    expect(
      maintenanceActionSchema.safeParse({
        action: 'delete_orphans',
        scanId: 'scan-1',
        candidateIds: ['cand-1'],
        confirmCount: 1,
      }).success
    ).toBe(true)

    expect(
      maintenanceActionSchema.safeParse({
        action: 'delete_orphans',
        scanId: 'scan-1',
        candidateIds: [],
        confirmCount: 0,
      }).success
    ).toBe(false)

    expect(
      maintenanceActionSchema.safeParse({
        action: 'wake_worker',
        worker: 'storage-deletion',
      }).success
    ).toBe(true)

    expect(
      maintenanceActionSchema.safeParse({
        action: 'delete_unused_models',
        modelIds: ['../etc'],
      }).success
    ).toBe(false)
  })
})
