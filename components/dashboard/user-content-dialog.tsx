'use client'

import { useState } from 'react'

import {
  Globe,
  KeyRound,
  Link2,
  Lock,
  MoreVertical,
  Search,
  Trash2,
} from 'lucide-react'

import { FileSettingsDialog } from '@/components/dashboard/file-settings-dialog'
import { PageControls } from '@/components/dashboard/page-controls'
import type {
  UserFiles,
  UserUrls,
} from '@/components/dashboard/use-user-content'
import { accountName, countOf } from '@/components/dashboard/user-list-utils'
import { FileTypeIcon } from '@/components/file/file-type-icon'
import {
  destructiveActionClassName,
  formDialogBodyClassName,
  formDialogClassName,
} from '@/components/shared/form-styles'
import Image from '@/components/shared/image'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'

import { hasThumbnail } from '@/lib/files/file-kind'
import type { AccountFile } from '@/lib/files/manage'
import { fileUrls, thumbnailLoader } from '@/lib/files/urls'
import { type AccountShortLink, shortLinkUrl } from '@/lib/links/url'
import type { Permission } from '@/lib/permissions/catalog'
import { cn, formatFileSize } from '@/lib/utils'
import { scrollFadeRef } from '@/lib/utils/scroll-fade'

import type { User } from '@/hooks/use-user-management'

type Can = (permission: Permission) => boolean

function VisibilityBadge({
  file,
  className,
}: {
  file: Pick<AccountFile, 'visibility'>
  className?: string
}) {
  const isProtected = file.visibility === 'PROTECTED'
  const Icon = isProtected
    ? KeyRound
    : file.visibility === 'PRIVATE'
      ? Lock
      : Globe
  // Private files are what a moderator scans for, so they take the amber
  // status tone; public and password ones stay neutral.
  const isPrivate = file.visibility === 'PRIVATE'
  return (
    <Badge variant={isPrivate ? 'warning' : 'neutral'} className={className}>
      <Icon aria-hidden="true" />
      {isProtected ? 'Password' : isPrivate ? 'Private' : 'Public'}
    </Badge>
  )
}

// A hairline keeps light screenshots from dissolving into the row.
function FilePreview({
  file,
  failed,
  onFailed,
}: {
  file: AccountFile
  failed: boolean
  onFailed: () => void
}) {
  if (hasThumbnail(file) && !failed) {
    return (
      <div className="relative flex h-10 w-10 items-center justify-center overflow-hidden rounded-md border bg-muted/30">
        <Image
          // Flare's own resizer reads the file with this browser's session,
          // which moderation previews need.
          loader={thumbnailLoader}
          src={fileUrls(file).thumbnail}
          alt={file.name}
          fill
          className="object-cover"
          sizes="40px"
          priority={false}
          loading="lazy"
          // A video without a frame keeps its icon.
          onError={onFailed}
        />
      </div>
    )
  }
  return (
    <div className="flex h-10 w-10 items-center justify-center rounded-md border bg-muted/30 text-muted-foreground">
      <FileTypeIcon file={file} className="h-4 w-4" />
    </div>
  )
}

/**
 * One user's files and short links, for a moderator to review, with the
 * file dialogs it opens.
 */
export function UserContentDialog({
  user,
  files,
  urls,
  can,
  onClose,
  onCloseAutoFocus,
}: {
  user: User | null
  files: UserFiles
  urls: UserUrls
  can: Can
  onClose: () => void
  onCloseAutoFocus: (event: Event) => void
}) {
  const [selectedFile, setSelectedFile] = useState<AccountFile | null>(null)
  const [isFileSettingsOpen, setIsFileSettingsOpen] = useState(false)
  const [isFileDeleteDialogOpen, setIsFileDeleteDialogOpen] = useState(false)

  return (
    <>
      <Dialog
        open={Boolean(user)}
        onOpenChange={(open) => {
          if (!open) onClose()
        }}
      >
        <DialogContent
          onCloseAutoFocus={onCloseAutoFocus}
          className={cn(formDialogClassName, 'max-w-4xl')}
        >
          <DialogHeader className="shrink-0">
            <DialogTitle>
              {user && accountName(user)}&apos;s content
            </DialogTitle>
            <DialogDescription className="break-all">
              {user?.email}
            </DialogDescription>
          </DialogHeader>

          {/* The tables scroll under the title, with a fade while more
              rows follow. */}
          <div ref={scrollFadeRef} className={formDialogBodyClassName}>
            <Tabs defaultValue="files" className="w-full">
              <TabsList className="grid w-full grid-cols-2 sm:inline-grid sm:w-auto">
                <TabsTrigger value="files">
                  Files
                  {files.pagination &&
                    !files.loading &&
                    ` (${files.pagination.total.toLocaleString('en-US')})`}
                </TabsTrigger>
                <TabsTrigger value="urls">
                  Links
                  {urls.pagination &&
                    !urls.loading &&
                    ` (${urls.pagination.total.toLocaleString('en-US')})`}
                </TabsTrigger>
              </TabsList>

              <TabsContent value="files" tabIndex={-1}>
                <UserFilesTab
                  owner={user?.name ?? undefined}
                  files={files}
                  can={can}
                  onSettings={(file) => {
                    setSelectedFile(file)
                    setIsFileSettingsOpen(true)
                  }}
                  onDelete={(file) => {
                    setSelectedFile(file)
                    setIsFileDeleteDialogOpen(true)
                  }}
                />
              </TabsContent>

              <TabsContent value="urls" tabIndex={-1}>
                <UserUrlsTab
                  owner={user?.name ?? undefined}
                  urls={urls}
                  can={can}
                />
              </TabsContent>
            </Tabs>
          </div>
        </DialogContent>
      </Dialog>

      <FileSettingsDialog
        file={selectedFile}
        isOpen={isFileSettingsOpen}
        // The file stays selected, so the dialog doesn't change as it closes.
        onClose={() => setIsFileSettingsOpen(false)}
        onSave={async (changes, done) =>
          selectedFile
            ? files.update(selectedFile.id, changes, done)
            : undefined
        }
      />

      <AlertDialog
        open={isFileDeleteDialogOpen}
        onOpenChange={setIsFileDeleteDialogOpen}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this file?</AlertDialogTitle>
            <AlertDialogDescription className="break-words">
              <span className="font-medium text-foreground">
                {selectedFile?.name}
              </span>{' '}
              will be deleted permanently. Its link will stop working.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel
              onClick={() => {
                setSelectedFile(null)
                setIsFileDeleteDialogOpen(false)
              }}
            >
              Cancel
            </AlertDialogCancel>
            <AlertDialogAction
              className={destructiveActionClassName}
              onClick={() => {
                if (selectedFile) {
                  void files.remove(selectedFile.id)
                }
                setSelectedFile(null)
                setIsFileDeleteDialogOpen(false)
              }}
            >
              Delete file
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}

function ContentFailure({
  kind,
  page,
  onRetry,
}: {
  kind: 'files' | 'links'
  page: number
  onRetry: (page: number) => void
}) {
  return (
    <div className="flex min-h-28 flex-col items-center justify-center gap-2 px-4 text-center text-sm">
      <p role="status" className="font-medium">
        Couldn’t load {kind}.
      </p>
      <Button
        type="button"
        size="sm"
        variant="outline"
        onClick={() => onRetry(page)}
      >
        Try again
      </Button>
    </div>
  )
}

function UserFilesTab({
  owner,
  files,
  can,
  onSettings,
  onDelete,
}: {
  owner: string | undefined
  files: UserFiles
  can: Can
  onSettings: (file: AccountFile) => void
  onDelete: (file: AccountFile) => void
}) {
  const { filters, pagination } = files
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-3">
        <div className="relative min-w-0 basis-full sm:flex-1 sm:basis-auto">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
            aria-hidden="true"
          />
          <Input
            aria-label="Search this user’s files"
            placeholder="Search files…"
            value={filters.search}
            onChange={(e) => files.filter({ search: e.target.value })}
            className="pl-9"
          />
        </div>
        <Select
          value={filters.visibility || 'all'}
          onValueChange={(value) =>
            files.filter({
              visibility:
                value === 'all' ? null : (value as 'PUBLIC' | 'PRIVATE'),
            })
          }
        >
          <SelectTrigger
            aria-label="Filter user files by access"
            className="min-w-0 flex-1 sm:w-40 sm:flex-none"
          >
            <SelectValue placeholder="Any access" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Any access</SelectItem>
            <SelectItem value="PUBLIC">Public</SelectItem>
            <SelectItem value="PRIVATE">Private</SelectItem>
          </SelectContent>
        </Select>
        <Select
          value={filters.type || 'all'}
          onValueChange={(value) =>
            files.filter({ type: value === 'all' ? '' : value })
          }
        >
          <SelectTrigger
            aria-label="Filter user files by type"
            className="min-w-0 flex-1 sm:w-40 sm:flex-none"
          >
            <SelectValue placeholder="All file types" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All file types</SelectItem>
            <SelectItem value="image/">Images</SelectItem>
            <SelectItem value="video/">Videos</SelectItem>
            <SelectItem value="audio/">Audio</SelectItem>
            <SelectItem value="text/">Text</SelectItem>
            <SelectItem value="application/">Other files</SelectItem>
          </SelectContent>
        </Select>
      </div>

      <div className="overflow-hidden rounded-xl border">
        {/* Columns drop away on narrow screens; their details move
          under the name and the menu stays on the right. */}
        <Table
          className="table-fixed"
          aria-label={`Files uploaded by ${owner ?? 'this user'}`}
        >
          {/* The screen-reader-only header cannot size mobile columns. */}
          <colgroup className="sm:hidden">
            <col className="w-14" />
            <col />
            <col className="w-12" />
          </colgroup>
          <TableHeader className="sr-only bg-muted/30 sm:not-sr-only sm:table-header-group">
            <TableRow>
              <TableHead className="w-14">
                <span className="sr-only">Preview</span>
              </TableHead>
              <TableHead>Name</TableHead>
              <TableHead className="hidden w-32 lg:table-cell">Type</TableHead>
              <TableHead className="hidden w-[6.5rem] sm:table-cell">
                Access
              </TableHead>
              <TableHead className="hidden w-24 text-right sm:table-cell">
                Size
              </TableHead>
              <TableHead className="hidden w-24 text-right md:table-cell">
                Uploaded
              </TableHead>
              <TableHead className="w-12 px-2 text-center sm:w-20">
                <span className="sr-only sm:not-sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {!files.loading &&
              files.files.map((file) => (
                <UserFileRow
                  key={file.id}
                  file={file}
                  previewFailed={files.failedPreviews.has(file.id)}
                  onPreviewFailed={() => files.previewFailed(file.id)}
                  can={can}
                  onSettings={() => onSettings(file)}
                  onDelete={() => onDelete(file)}
                />
              ))}
          </TableBody>
        </Table>
        {/* Outside the table: a spanning cell would upset the
          fixed column widths when columns are hidden. */}
        {files.failedPage !== null ? (
          <ContentFailure
            kind="files"
            page={files.failedPage}
            onRetry={files.showPage}
          />
        ) : (
          (files.loading || files.files.length === 0) && (
            <p
              role="status"
              className="grid h-28 place-items-center px-4 text-center text-sm text-muted-foreground"
            >
              {files.loading
                ? 'Loading files…'
                : filters.search || filters.visibility || filters.type
                  ? 'No files match these filters.'
                  : 'No files yet.'}
            </p>
          )
        )}
      </div>

      {pagination && pagination.pages > 1 && (
        <PageControls
          page={files.page}
          pages={pagination.pages}
          noun="files"
          onPage={files.showPage}
        />
      )}
    </div>
  )
}

function UserFileRow({
  file,
  previewFailed,
  onPreviewFailed,
  can,
  onSettings,
  onDelete,
}: {
  file: AccountFile
  previewFailed: boolean
  onPreviewFailed: () => void
  can: Can
  onSettings: () => void
  onDelete: () => void
}) {
  // react-doctor-disable-next-line react-doctor/no-locale-format-in-render -- these rows only exist after a client fetch the moderator starts, so nothing here is server-rendered to mismatch
  const uploaded = new Date(file.uploadedAt).toLocaleDateString()
  return (
    <TableRow>
      <TableCell>
        <FilePreview
          file={file}
          failed={previewFailed}
          onFailed={onPreviewFailed}
        />
      </TableCell>
      <TableCell className="py-3">
        <a
          href={fileUrls(file).page}
          target="_blank"
          rel="noopener noreferrer"
          title={file.name}
          className="block truncate rounded-sm font-semibold underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
        >
          {file.name}
        </a>
        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground md:hidden">
          <VisibilityBadge file={file} className="sm:hidden" />
          <span className="tabular-nums">
            <span className="sm:hidden">{formatFileSize(file.size)} · </span>
            {uploaded}
          </span>
        </div>
      </TableCell>
      <TableCell className="hidden lg:table-cell">
        <span className="block truncate" title={file.mimeType}>
          {file.mimeType}
        </span>
      </TableCell>
      <TableCell className="hidden sm:table-cell">
        <VisibilityBadge file={file} />
      </TableCell>
      <TableCell className="hidden whitespace-nowrap text-right tabular-nums sm:table-cell">
        {formatFileSize(file.size)}
      </TableCell>
      <TableCell className="hidden whitespace-nowrap text-right text-muted-foreground md:table-cell">
        {uploaded}
      </TableCell>
      <TableCell className="px-2 text-center">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8"
              aria-label={`Actions for ${file.name}`}
            >
              <MoreVertical className="h-4 w-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem
              disabled={!can('content.update')}
              onClick={onSettings}
            >
              <Lock className="h-4 w-4" />
              Settings
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={!can('content.delete')}
              className="text-destructive focus:text-destructive"
              onClick={onDelete}
            >
              <Trash2 className="h-4 w-4" />
              Delete
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </TableCell>
    </TableRow>
  )
}

function UserUrlsTab({
  owner,
  urls,
  can,
}: {
  owner: string | undefined
  urls: UserUrls
  can: Can
}) {
  const { pagination } = urls
  return (
    <div className="space-y-4">
      <div className="relative">
        <Search
          className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
          aria-hidden="true"
        />
        <Input
          aria-label="Search this user’s links"
          placeholder="Search links…"
          value={urls.search}
          onChange={(e) => urls.setSearch(e.target.value)}
          className="pl-9"
        />
      </div>

      <div className="overflow-hidden rounded-xl border">
        <Table
          className="table-fixed"
          aria-label={`Short links created by ${owner ?? 'this user'}`}
        >
          <colgroup className="sm:hidden">
            <col />
            <col className="w-12" />
          </colgroup>
          <TableHeader className="sr-only bg-muted/30 sm:not-sr-only sm:table-header-group">
            <TableRow>
              <TableHead className="pl-4 sm:w-40">Short link</TableHead>
              <TableHead className="hidden sm:table-cell">
                Destination
              </TableHead>
              <TableHead className="hidden w-20 text-right sm:table-cell">
                Clicks
              </TableHead>
              <TableHead className="hidden w-28 text-right md:table-cell">
                Created
              </TableHead>
              <TableHead className="w-12 px-2 text-center sm:w-20">
                <span className="sr-only sm:not-sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {!urls.loading &&
              urls.urls.map((url) => (
                <UserUrlRow
                  key={url.id}
                  url={url}
                  canDelete={can('content.delete')}
                  onDelete={() => void urls.remove(url.id)}
                />
              ))}
          </TableBody>
        </Table>
        {urls.failedPage !== null ? (
          <ContentFailure
            kind="links"
            page={urls.failedPage}
            onRetry={urls.showPage}
          />
        ) : (
          (urls.loading || urls.urls.length === 0) && (
            <p
              role="status"
              className="grid h-28 place-items-center px-4 text-center text-sm text-muted-foreground"
            >
              {urls.loading
                ? 'Loading links…'
                : urls.search
                  ? 'No matching links.'
                  : 'No links yet.'}
            </p>
          )
        )}
      </div>

      {pagination && pagination.pages > 1 && (
        <PageControls
          page={urls.page}
          pages={pagination.pages}
          noun="links"
          onPage={urls.showPage}
        />
      )}
    </div>
  )
}

function UserUrlRow({
  url,
  canDelete,
  onDelete,
}: {
  url: AccountShortLink
  canDelete: boolean
  onDelete: () => void
}) {
  // react-doctor-disable-next-line react-doctor/no-locale-format-in-render -- these rows only exist after a client fetch the moderator starts, so nothing here is server-rendered to mismatch
  const created = new Date(url.createdAt).toLocaleDateString()
  const [confirming, setConfirming] = useState(false)
  return (
    <TableRow>
      <TableCell className="py-3 pl-4">
        <a
          href={shortLinkUrl(url.shortCode)}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex max-w-full items-center gap-2 rounded-sm font-mono font-semibold underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Link2
            className="h-4 w-4 shrink-0 text-muted-foreground"
            aria-hidden="true"
          />
          <span className="truncate">{url.shortCode}</span>
        </a>
        <div className="mt-1 space-y-0.5 text-xs text-muted-foreground md:hidden">
          <a
            href={url.targetUrl}
            target="_blank"
            rel="noopener noreferrer"
            title={url.targetUrl}
            className="block truncate rounded-sm underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring sm:hidden"
          >
            {url.targetUrl}
          </a>
          {/* Breaks only between the two facts. */}
          <p>
            <span className="whitespace-nowrap tabular-nums sm:hidden">
              {countOf(url.clicks, 'click')} ·
            </span>{' '}
            <span className="whitespace-nowrap">Created {created}</span>
          </p>
        </div>
      </TableCell>
      <TableCell className="hidden sm:table-cell">
        <a
          href={url.targetUrl}
          target="_blank"
          rel="noopener noreferrer"
          title={url.targetUrl}
          className="block truncate rounded-sm underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
        >
          {url.targetUrl}
        </a>
      </TableCell>
      <TableCell className="hidden text-right tabular-nums sm:table-cell">
        {url.clicks.toLocaleString('en-US')}
      </TableCell>
      <TableCell className="hidden whitespace-nowrap text-right text-muted-foreground md:table-cell">
        {created}
      </TableCell>
      <TableCell className="px-2 text-center">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8"
              aria-label={`Actions for ${url.shortCode}`}
            >
              <MoreVertical className="h-4 w-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem
              disabled={!canDelete}
              className="text-destructive focus:text-destructive"
              onClick={() => setConfirming(true)}
            >
              <Trash2 className="h-4 w-4" />
              Delete
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <AlertDialog open={confirming} onOpenChange={setConfirming}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Delete this link?</AlertDialogTitle>
              <AlertDialogDescription>
                <span className="break-all font-mono text-foreground">
                  {shortLinkUrl(url.shortCode)}
                </span>{' '}
                will stop working. Anyone on this instance can reuse its ending.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction
                className={destructiveActionClassName}
                onClick={onDelete}
              >
                Delete link
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </TableCell>
    </TableRow>
  )
}
