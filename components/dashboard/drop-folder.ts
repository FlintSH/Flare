import { folderDestination, libraryHref } from '@/lib/library/contract'
import { allows } from '@/lib/permissions/actions'
import type { PermissionSubject } from '@/lib/permissions/catalog'

/**
 * The folder open in Files, which a drop uploads into when the role may save
 * new files into folders. The server refuses folder destinations otherwise.
 */
export function dropFolder(
  location: { pathname: string; search: string },
  user: PermissionSubject | null | undefined
) {
  if (!allows(user, 'fileIntoFolder') || location.pathname !== libraryHref())
    return null
  return folderDestination(new URLSearchParams(location.search).get('folder'))
}
