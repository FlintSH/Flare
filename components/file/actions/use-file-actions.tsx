import { type ReactNode, useState } from 'react'

import { FileType } from '@/types/components/file'

import {
  FILE_ACTIONS,
  type FileActionDescriptor,
  type FileActionId,
  fileActionAllowed,
} from '@/components/dashboard/file-card/actions'
import {
  ArchiveBrowserDialog,
  DeleteFilesDialog,
} from '@/components/dashboard/library-dialogs'
import { OcrDialog } from '@/components/shared/ocr-dialog'
import { useLinkFormat } from '@/components/upload/link-format'

import { copyText } from '@/lib/client/clipboard'
import { fileUrls } from '@/lib/files/urls'
import { formatLink } from '@/lib/uploads/link-formats'

import { useOcr } from '@/hooks/use-ocr'
import { usePermissions } from '@/hooks/use-permissions'
import { useRequestLifetime } from '@/hooks/use-request-lifetime'
import { useToast } from '@/hooks/use-toast'

/** What an action does where the file is shown; one without an entry isn't offered. */
export interface FileActionHandler {
  run?: () => void
  href?: string
  download?: string
  disabled?: boolean
}

export interface FileActionsOptions {
  /** After the file is deleted. */
  onDelete?: (id: string) => void
  onBrowseArchive?: () => void
  onEditTags?: () => void
  /** Offers text extraction (and its dialog): the sheet does, cards don't. */
  ocr?: boolean
}

/**
 * The quick actions on one file, shared by its card's menu and its sheet:
 * the same handlers, permissions and dialogs, so an action behaves the same
 * in both. Everything else about a file is changed in its sheet. The caller
 * renders `dialogs` once beside the controls.
 */
export function useFileActions(
  file: FileType,
  { onDelete, onBrowseArchive, onEditTags, ocr: offersOcr }: FileActionsOptions
) {
  const { user } = usePermissions()
  const { toast } = useToast()
  const lifetime = useRequestLifetime()
  const [deleting, setDeleting] = useState(false)
  const urls = fileUrls(file)
  const ocr = useOcr(urls.ocr)

  // What Copy gives, as chosen under “Copy as” in the file sheet or after
  // an upload: the card copies in that format too.
  const [linkFormat] = useLinkFormat()

  const handleCopyLink = async () => {
    const { signal } = lifetime.current
    if (signal.aborted) return
    const copied = await copyText(
      formatLink(linkFormat, {
        link: fileUrls(file, { origin: window.location.origin }).page,
        name: file.name,
        type: file.mimeType,
      })
    )
    if (signal.aborted) return
    if (copied) toast({ title: 'Link copied' })
    else
      toast({
        title: 'Couldn’t copy the link',
        description: 'Open the file and copy its address from your browser.',
        variant: 'destructive',
      })
  }

  const isImage = file.mimeType.startsWith('image/')
  const permitted = (id: FileActionId) => fileActionAllowed(user, id)
  const browseArchive = permitted('browseArchive') ? onBrowseArchive : undefined
  // What each action does here; one without an entry isn't offered.
  const handlers: Partial<Record<FileActionId, FileActionHandler>> = {
    ...(browseArchive && { browseArchive: { run: browseArchive } }),
    copyLink: { run: () => void handleCopyLink() },
    download: { href: urls.download, download: file.name },
    ...(onEditTags && { editTags: { run: onEditTags } }),
    ...(offersOcr &&
      isImage && {
        ocr: { run: () => void ocr.extract(), disabled: ocr.loading },
      }),
    delete: {
      run: () => DeleteFilesDialog.show(() => setDeleting(true)),
    },
  }
  const offered = (id: FileActionId) =>
    permitted(id) ? handlers[id] : undefined
  // The tag count opens the file's tags only where the role can edit them.
  const editTags = offered('editTags')
  // The archive browser is fetched on first use. That starts when the
  // pointer or the keyboard reaches a card, so it's usually here in time.
  const preloadDialogs = () => {
    if (browseArchive) ArchiveBrowserDialog.preload()
  }

  const menuLabel = (id: FileActionId) => {
    const { menu }: FileActionDescriptor = FILE_ACTIONS[id]
    return typeof menu === 'function'
      ? menu({
          hasPassword: file.hasPassword,
          busy: ocr.loading,
          format: linkFormat,
        })
      : (menu ?? '')
  }

  const dialogs: ReactNode = (
    <>
      {deleting && (
        <DeleteFilesDialog
          files={[file]}
          onRemaining={(left) => {
            if (!left.length) onDelete?.(file.id)
          }}
          onClose={() => setDeleting(false)}
        />
      )}
      {offersOcr && <OcrDialog {...ocr.dialog} filename={file.name} />}
    </>
  )

  return {
    urls,
    editTags,
    offered,
    permitted,
    menuLabel,
    ocrBusy: ocr.loading,
    preloadDialogs,
    dialogs,
  }
}
