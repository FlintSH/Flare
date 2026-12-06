import { Readable } from 'node:stream'

import { HttpError } from '@/lib/http/errors'
import { getStorageProvider } from '@/lib/storage'

import { accountArchive, findExportedAccount } from './export-archive'

/** `flare-data-export-<milliseconds>.zip`, from when the export started. */
export const exportFilename = (startedAt: Date) =>
  `flare-data-export-${startedAt.getTime()}.zip`

/**
 * The account's data export streamed as it is read, for API tokens and agents.
 * `signal` is the request's, so a client that leaves stops the export. The
 * Profile page prepares exports in the background instead (export-jobs.ts).
 */
export async function exportAccountData(
  userId: string,
  { signal }: { signal: AbortSignal }
): Promise<{ filename: string; body: ReadableStream<Uint8Array> }> {
  const account = await findExportedAccount(userId)
  if (!account) throw new HttpError(404, 'User not found')
  const storage = await getStorageProvider()
  const snapshotAt = new Date()
  const { archive } = accountArchive(account, { storage, snapshotAt, signal })
  return {
    filename: exportFilename(snapshotAt),
    body: Readable.toWeb(archive) as ReadableStream<Uint8Array>,
  }
}
