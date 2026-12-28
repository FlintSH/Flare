import { contentDisposition } from '@/lib/files/content-disposition'
import { prepareSignal, withFileAdmission } from '@/lib/files/stream-guard'
import { parseByteRange } from '@/lib/http/byte-range'
import { HttpError } from '@/lib/http/errors'
import { routes } from '@/lib/http/route'
import { isMissingObject } from '@/lib/storage/missing'
import {
  StorageTargetChangedError,
  getStorageProviderForTarget,
} from '@/lib/storage/target-provider'
import { parseStorageTarget } from '@/lib/storage/targets'
import { exportFilename } from '@/lib/users/export'
import { requireExportOwner } from '@/lib/users/export-access'
import { readyExport, signedLifetimeSeconds } from '@/lib/users/export-jobs'
import { streamStorageObject } from '@/lib/utils/stream-object'

const api = routes('/api/profile/export/prepared/download', {
  failure: { message: 'The export could not be downloaded.' },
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
      const signed = await storage.getDownloadUrl(
        prepared.path,
        filename,
        'application/zip',
        signedLifetimeSeconds(prepared.expiresAt)
      )
      if (signed)
        return new Response(null, {
          status: 302,
          headers: { Location: signed },
        })

      const size = await storage.getFileSize(
        prepared.path,
        prepareSignal(request)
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
      const status = range ? 206 : 200
      const responseHeaders = {
        ...headers,
        'Content-Length': String(range ? range.end - range.start + 1 : size),
        ...(range && {
          'Content-Range': `bytes ${range.start}-${range.end}/${size}`,
        }),
      }
      if (request.method === 'HEAD')
        return new Response(null, { status, headers: responseHeaders })

      return await streamStorageObject({
        request,
        storage,
        path: prepared.path,
        requester: `user:${user.id}`,
        headers: responseHeaders,
        status,
        range,
        local: true,
      })
    } catch (error) {
      if (request.signal.aborted) return new Response(null, { status: 204 })
      // The ZIP is gone, or the storage it was written to has been replaced.
      if (isMissingObject(error) || error instanceof StorageTargetChangedError)
        throw gone()
      throw error
    }
  })
)
