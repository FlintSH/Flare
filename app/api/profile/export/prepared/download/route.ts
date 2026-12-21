import type { Readable } from 'node:stream'

import { contentDisposition } from '@/lib/files/content-disposition'
import { localFileBody } from '@/lib/files/sized-body'
import {
  FILE_STREAM_LIMITS,
  acquireFileStreamSlot,
  busyStreamResponse,
  isStreamAbort,
  openGuardedStreamResponse,
  withFileAdmission,
} from '@/lib/files/stream-guard'
import { parseByteRange } from '@/lib/http/byte-range'
import { HttpError } from '@/lib/http/errors'
import { routes } from '@/lib/http/route'
import { loggers } from '@/lib/logger'
import { isMissingObject } from '@/lib/storage/missing'
import {
  StorageTargetChangedError,
  getStorageProviderForTarget,
} from '@/lib/storage/target-provider'
import { parseStorageTarget } from '@/lib/storage/targets'
import { exportFilename } from '@/lib/users/export'
import { requireExportOwner } from '@/lib/users/export-access'
import { readyExport, signedLifetimeSeconds } from '@/lib/users/export-jobs'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const api = routes('/api/profile/export/prepared/download', {
  failure: { message: 'The export could not be downloaded.' },
  logger: loggers.users,
  headers: { 'Cache-Control': 'private, no-store' },
})

const gone = () => new HttpError(404, 'This export is no longer available.')

/**
 * The account's finished export, named by `?id=` so a page showing an
 * export that has since been replaced gets a 404, never the newer ZIP. S3
 * sends it from a signed URL; local storage sends it from here with its
 * length and byte ranges, so an interrupted download can resume.
 */
export const GET = api((request) =>
  withFileAdmission(request, async () => {
    const user = await requireExportOwner(request)
    const prepared = await readyExport(
      user.id,
      new URL(request.url).searchParams.get('id')
    )
    const target = parseStorageTarget(prepared.storageTarget)
    if (!target) throw gone()
    const filename = exportFilename(prepared.snapshotAt)
    try {
      const storage = await getStorageProviderForTarget(target)
      // It may have run out while its storage was looked up. The URL's
      // lifetime counts from this moment, whenever signing finishes, so it
      // never outlasts the export.
      const now = new Date()
      const left = () => prepared.expiresAt.getTime() - Date.now()
      // A signed URL lasts whole seconds; a local download needs none.
      if (left() < (storage.kind === 'local' ? 1 : 1_000)) throw gone()
      const lifetime = signedLifetimeSeconds(prepared.expiresAt, now.getTime())
      const signed = await storage.getDownloadUrl(
        prepared.path,
        filename,
        'application/zip',
        lifetime,
        now
      )
      // Signed to the second: a URL that ran out while it was signed is no
      // use to anyone.
      const urlUntil = Math.floor(now.getTime() / 1000) * 1000 + lifetime * 1000
      if (left() <= 0 || (signed && Date.now() >= urlUntil)) throw gone()
      if (signed)
        return new Response(null, {
          status: 302,
          headers: { Location: signed },
        })

      const size = await storage.getFileSize(
        prepared.path,
        AbortSignal.any([
          request.signal,
          AbortSignal.timeout(FILE_STREAM_LIMITS.prepareTimeoutMs),
        ])
      )
      const headers: Record<string, string> = {
        'Content-Type': 'application/zip',
        'Content-Disposition': contentDisposition(filename, 'attachment'),
        'Accept-Ranges': 'bytes',
        'X-Content-Type-Options': 'nosniff',
      }
      const range = parseByteRange(request.headers.get('range'), size)
      if (range === 'unsatisfiable')
        return new Response(null, {
          status: 416,
          headers: { ...headers, 'Content-Range': `bytes */${size}` },
        })
      if (left() <= 0) throw gone()
      const length = range ? range.end - range.start + 1 : size
      const responseHeaders = {
        ...headers,
        'Content-Length': String(length),
        ...(range && {
          'Content-Range': `bytes ${range.start}-${range.end}/${size}`,
        }),
      }
      if (request.method === 'HEAD')
        return new Response(null, {
          status: range ? 206 : 200,
          headers: responseHeaders,
        })

      const release = await acquireFileStreamSlot(
        `user:${user.id}`,
        request.signal
      )
      if (release === 'aborted') return new Response(null, { status: 204 })
      if (release === 'busy') return busyStreamResponse()

      // Bun.serve sends a stream without its length, so a local ZIP goes out
      // as a file body Bun sends with it.
      const local = localFileBody(
        storage,
        prepared.path,
        range,
        responseHeaders
      )
      if (local) {
        try {
          // Bun opens the file once this returns: a ZIP deleted or expired
          // meanwhile answers 404 rather than Bun's own error page.
          await storage.getFileSize(
            prepared.path,
            AbortSignal.any([
              request.signal,
              AbortSignal.timeout(FILE_STREAM_LIMITS.prepareTimeoutMs),
            ])
          )
          if (left() <= 0) throw gone()
          return new Response(local, {
            status: range ? 206 : 200,
            headers: responseHeaders,
          })
        } finally {
          release()
        }
      }

      let body: Readable
      try {
        body = await storage.getFileStream(
          prepared.path,
          range ?? undefined,
          request.signal
        )
      } catch (error) {
        release()
        throw error
      }
      // A ZIP deleted since its size was read answers 404, not a download
      // that breaks after its headers were sent. Opening may also have taken it
      // past its expiry time.
      return await openGuardedStreamResponse(
        request,
        body,
        {
          status: range ? 206 : 200,
          headers: responseHeaders,
        },
        release,
        {
          onReady: () => {
            if (left() <= 0) throw gone()
          },
        }
      )
    } catch (error) {
      if (request.signal.aborted || isStreamAbort(error))
        return new Response(null, { status: 204 })
      // The ZIP is gone, or the storage it was written to has been replaced.
      if (isMissingObject(error) || error instanceof StorageTargetChangedError)
        throw gone()
      throw error
    }
  })
)
