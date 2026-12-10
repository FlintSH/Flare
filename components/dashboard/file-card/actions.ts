import {
  Archive,
  Download,
  Eye,
  FolderInput,
  KeyRound,
  Link as LinkIcon,
  type LucideIcon,
  ScanText,
  Tag,
  Timer,
  Trash2,
} from 'lucide-react'

import { type Action, allows } from '@/lib/permissions/actions'
import type { PermissionSubject } from '@/lib/permissions/catalog'
import type { LinkFormat } from '@/lib/uploads/link-formats'

/** What a file menu's item can depend on. */
export interface FileMenuState {
  hasPassword: boolean
  busy: boolean
  /** What Copy gives: the format chosen under “Copy as”. */
  format: LinkFormat
}

export interface FileActionDescriptor {
  icon: LucideIcon
  /** The permission-table action it needs; none when seeing the file is enough. */
  needs?: Action
  /** Offered with any one of these: it holds a control for each. */
  anyOf?: readonly Action[]
  /** The file menu's item. */
  menu?: string | ((state: FileMenuState) => string)
  /** The selection bar's button. */
  batch?: string
  /** The button's words where there is less room: the bar on a phone. */
  batchShort?: string
}

/** A file's Copy control names what it copies, on a card and over a picture. */
export const COPY_ITEMS: Record<LinkFormat, string> = {
  link: 'Copy link',
  direct: 'Copy direct link',
  markdown: 'Copy Markdown',
}

/** Every action the library offers on files, with what each needs. */
export const FILE_ACTIONS = {
  browseArchive: { icon: Archive, needs: 'viewFiles', menu: 'Browse archive' },
  copyLink: {
    icon: LinkIcon,
    needs: 'shareFiles',
    menu: ({ format }) => COPY_ITEMS[format],
  },
  download: {
    icon: Download,
    menu: 'Download file',
  },
  editTags: {
    icon: Tag,
    needs: 'tagFiles',
    menu: 'Edit tags',
    batch: 'Edit tags',
  },
  move: {
    icon: FolderInput,
    needs: 'moveFiles',
    menu: 'Move to folder',
    batch: 'Move',
  },
  visibility: {
    icon: Eye,
    needs: 'shareFiles',
    menu: 'Change visibility',
  },
  password: {
    icon: KeyRound,
    needs: 'shareFiles',
    menu: ({ hasPassword }) =>
      hasPassword ? 'Manage password' : 'Add password',
  },
  expiration: {
    icon: Timer,
    needs: 'manageExpiration',
    menu: 'Manage expiration',
  },
  ocr: {
    icon: ScanText,
    menu: ({ busy }) => (busy ? 'Extracting text…' : 'Extract text (OCR)'),
  },
  delete: {
    icon: Trash2,
    needs: 'deleteFiles',
    menu: 'Delete file',
    batch: 'Delete',
  },
  createArchive: {
    icon: Archive,
    needs: 'createArchive',
    batch: 'Create archive',
  },
  /**
   * The file sheet for the selected files together: its Access and Expires
   * rows, each under the permission it needs on one file.
   */
  access: {
    icon: Eye,
    anyOf: ['shareFiles', 'manageExpiration'],
    // “Expiration”, as the file's own words have it (“Expiration set”).
    batch: 'Access and expiration',
    batchShort: 'Access',
  },
} satisfies Record<string, FileActionDescriptor>

export type FileActionId = keyof typeof FILE_ACTIONS

export function fileActionAllowed(
  subject: PermissionSubject | null | undefined,
  id: FileActionId
): boolean {
  const { needs, anyOf } = FILE_ACTIONS[id] as FileActionDescriptor
  return (
    (!needs || allows(subject, needs)) &&
    (!anyOf || anyOf.some((action) => allows(subject, action)))
  )
}

/**
 * The card menu's groups, in order: the quick things. Everything about the
 * file itself (who can open it, password, expiry, folder, tags, text in
 * images) is in its sheet, which a click on the card opens.
 */
export const CARD_MENU = [
  ['browseArchive', 'copyLink', 'download'],
  ['delete'],
] as const satisfies readonly (readonly FileActionId[])[]

/** The selection bar's actions, in order. Select is available when one is. */
export const BATCH_ACTIONS = [
  'createArchive',
  'move',
  'editTags',
  'access',
  'delete',
] as const satisfies readonly FileActionId[]
export type BatchAction = (typeof BATCH_ACTIONS)[number]
