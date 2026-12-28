import { setAuditOutcome } from '@/lib/audit'
import { checkFileAccess } from '@/lib/files/access'
import type { DeliveredFile, FileGrant } from '@/lib/files/delivery'
import { type FileAddress, fileUrls } from '@/lib/files/urls'
import { normalizeMimeType } from '@/lib/security/file-validation'
import { getStorageProvider } from '@/lib/storage'

/** One video or audio type. Browsers take the last of a list, such as `video/x, text/html`. */
const PLAYABLE = /^(video|audio)\/[a-z0-9!#$&^_.+-]+$/

/** Resolve a playback address only after the route has authorized the request. */
export async function playbackUrl(
  { file, session, password }: FileGrant<DeliveredFile & FileAddress>,
  useStorage: boolean
) {
  // Storage answers without the sandbox `/raw` has, so it only sends media.
  const type = normalizeMimeType(file.mimeType)
  const signed =
    useStorage && PLAYABLE.test(type)
      ? await (await getStorageProvider()).getPublicUrl(file.path, type)
      : null

  // Public access can end while storage signs the URL. Checking without
  // the password also tells us whether the next request actually needs it.
  const access = await checkFileAccess(file, session)
  if (!access.allowed && access.reason !== 'password_required') {
    setAuditOutcome('denied')
    return null
  }
  return (
    signed ?? fileUrls(file, { password: access.allowed ? null : password }).raw
  )
}
