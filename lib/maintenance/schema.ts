import { z } from 'zod'

import { MAX_MISSING_REMOVE_BATCH, MAX_ORPHAN_DELETE_BATCH } from './types'

export const maintenanceScanRequestSchema = z.strictObject({
  /** Optional override of grace window in hours (default 24, minimum 24 for safety). */
  graceHours: z.number().int().min(24).max(720).optional(),
})

export const wakeableWorkerSchema = z.enum([
  'storage-deletion',
  'file-expiry',
  'mail',
  'webhooks',
  'data-exports',
  'data-export-expiry',
  'security-cleanup',
  'mcp-transfer-cleanup',
  'ocr-tags',
])

export const retryableQueueSchema = z.enum([
  'storage-deletion',
  'file-expiry',
  'mail',
  'webhooks',
])

export const maintenanceActionSchema = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('probe_storage'),
  }),
  z.strictObject({
    action: z.literal('delete_orphans'),
    scanId: z.string().min(1).max(128),
    candidateIds: z
      .array(z.string().min(1).max(128))
      .min(1)
      .max(MAX_ORPHAN_DELETE_BATCH),
    confirmCount: z.number().int().positive(),
    typedConfirm: z.string().max(64).optional(),
  }),
  z.strictObject({
    action: z.literal('clean_temp_uploads'),
  }),
  z.strictObject({
    action: z.literal('remove_missing_files'),
    scanId: z.string().min(1).max(128),
    fileIds: z
      .array(z.string().min(1).max(128))
      .min(1)
      .max(MAX_MISSING_REMOVE_BATCH),
    confirmCount: z.number().int().positive(),
  }),
  z.strictObject({
    action: z.literal('recalculate_quotas'),
    userIds: z.array(z.string().min(1).max(128)).max(1000).optional(),
  }),
  z.strictObject({
    action: z.literal('wake_worker'),
    worker: wakeableWorkerSchema,
  }),
  z.strictObject({
    action: z.literal('retry_queue'),
    queue: retryableQueueSchema,
  }),
  z.strictObject({
    action: z.literal('dismiss_storage_deletions'),
    ids: z.array(z.string().min(1).max(128)).min(1).max(200),
  }),
  z.strictObject({
    action: z.literal('clear_video_frames'),
    mode: z.enum(['failed_only', 'all']),
  }),
  z.strictObject({
    action: z.literal('prune_expired_records'),
  }),
  z.strictObject({
    action: z.literal('delete_unused_models'),
    modelIds: z
      .array(z.enum(['pp-ocrv6-small', 'clip-vit-b32-int8']))
      .min(1)
      .max(4)
      .optional(),
  }),
])

export type MaintenanceActionInput = z.infer<typeof maintenanceActionSchema>
