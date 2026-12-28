import { setAuditOutcome } from '@/lib/audit'
import { checkFileAccess } from '@/lib/files/access'
import type { DeliveredFile, FileGrant } from '@/lib/files/delivery'
import { type FileAddress, fileUrls } from '@/lib/files/urls'
import { getStorageProvider } from '@/lib/storage'

/** Resolve a playback address only after the route has authorized the request. */
export async function playbackUrl(
  { file, session, password }: FileGrant<DeliveredFile & FileAddress>,
  useStorage: boolean
) {
  const signed = useStorage
    ? await (await getStorageProvider()).getPublicUrl(file.path, file.mimeType)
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
