import { z } from 'zod'

import { MAX_MISSING_REMOVE_BATCH, MAX_ORPHAN_DELETE_BATCH } from './types'

const id = z.string().min(1).max(128)
const idList = (max: number) => z.array(id).min(1).max(max)

export const maintenanceActionSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('probe_storage') }),
  z.strictObject({
    action: z.literal('delete_orphans'),
    scanId: id,
    candidateIds: idList(MAX_ORPHAN_DELETE_BATCH),
    typedConfirm: z.string().max(64).optional(),
  }),
  z.strictObject({ action: z.literal('clean_temp_uploads') }),
  z.strictObject({
    action: z.literal('remove_missing_files'),
    scanId: id,
    fileIds: idList(MAX_MISSING_REMOVE_BATCH),
  }),
  z.strictObject({ action: z.literal('recalculate_quotas') }),
  z.strictObject({
    action: z.literal('retry_queue'),
    queue: z.enum(['storage-deletion', 'file-expiry', 'mail', 'webhooks']),
  }),
  z.strictObject({
    action: z.literal('dismiss_storage_deletions'),
    ids: idList(200),
  }),
  z.strictObject({
    action: z.literal('clear_video_frames'),
    mode: z.enum(['failed_only', 'all']),
  }),
  z.strictObject({ action: z.literal('delete_unused_models') }),
])

export type MaintenanceActionInput = z.infer<typeof maintenanceActionSchema>
