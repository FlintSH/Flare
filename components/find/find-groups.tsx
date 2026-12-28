import { type ReactNode } from 'react'

import { FileType } from '@/types/components/file'
import { formatDistanceToNowStrict } from 'date-fns'
import {
  AlertCircle,
  ArrowRight,
  CalendarDays,
  Eye,
  FileText,
  Folder,
  Link as LinkIcon,
  Loader2,
  Moon,
  Plus,
  Search,
  Settings2,
  Shapes,
  Sun,
  Tag,
  Upload,
  Wrench,
} from 'lucide-react'

import { FileTypeIcon } from '@/components/file/file-type-icon'

import { SEARCHABLE_MAX } from '@/lib/client/give'
import { handOff } from '@/lib/client/handoff'
import { hasThumbnail } from '@/lib/files/file-kind'
import { fileUrls, thumbnailLoader } from '@/lib/files/urls'
import {
  type LibraryFilters,
  UNFILED,
  libraryHref,
  readLibraryFilters,
} from '@/lib/library/contract'
import {
  NARROW_HINTS,
  NOTHING_NARROWED,
  type NarrowKind,
  type NarrowingContext,
  filterTokens,
  isNarrowed,
  suggestFilters,
} from '@/lib/library/narrowing'
import { type ShortLink, shortLinkUrl } from '@/lib/links/url'
import { type Place } from '@/lib/navigation/places'
import {
  type Listed,
  type Start,
  listPlaces,
  startHref,
} from '@/lib/navigation/starts'
import { allows } from '@/lib/permissions/actions'
import { FIND_LIMIT, type FoundFolder } from '@/lib/search/contract'
import { formatFileSize } from '@/lib/utils'

import { newIntentHref } from '@/hooks/use-new-intent'

import { ownKeys } from './find-memory'
import type { FindGroup, FindRow, RowContext } from './use-find'

const readable = (url: string) => url.replace(/^https?:\/\//, '')

/** A start with its own picture; the rest make something new. */
const START_ICONS: Record<string, ReactNode> = {
  upload: <Upload className="h-4 w-4" />,
  paste: <FileText className="h-4 w-4" />,
  shorten: <LinkIcon className="h-4 w-4" />,
}

const FILTER_ICONS: Record<NarrowKind, ReactNode> = {
  type: <Shapes className="h-4 w-4" />,
  visibility: <Eye className="h-4 w-4" />,
  tag: <Tag className="h-4 w-4" />,
  date: <CalendarDays className="h-4 w-4" />,
}

/** Everything the field can offer, in the order the list shows it. */
export function findGroups(ctx: RowContext): FindGroup[] {
  const canCopy = allows(ctx.user, 'shareFiles')
  const fileRows = (files: FileType[]) =>
    files.map((file) => fileRow(file, ctx.openFile, canCopy))
  if (!ctx.trimmed)
    return ctx.recentFiles.length
      ? [{ heading: 'Recent', rows: fileRows(ctx.recentFiles) }]
      : []

  const { lookup, inLibrary, reason } = ctx
  const results = reason ? null : lookup.results
  const groups: FindGroup[] = [
    { heading: 'Text', rows: heldRows(ctx) },
    { heading: 'Filters', rows: filterRows(ctx) },
    ...placeGroups(ctx),
  ]

  // Only matches from the previous answer go stale. Actions in the same
  // group can still be chosen while the next answer loads.
  const matches = (rows: FindRow[]) =>
    lookup.state === 'loading'
      ? rows.map((row) => ({ ...row, stale: true }))
      : rows

  // The library's grid already lists matching files. The overlay puts them
  // first, but a lone action to search all files comes after the suggestions.
  const files = inLibrary ? [] : (results?.files ?? [])
  const rows = matches(fileRows(files))
  groups.push({
    heading: 'Folders',
    rows: matches(folderRows(ctx, results?.folders ?? [])),
  })
  if (!inLibrary && !reason) {
    groups.push({
      heading: 'Links',
      rows: matches(linkRows(ctx, results?.links ?? [])),
    })
    groups.push({
      heading: 'Your files and links',
      rows: [],
      state: searchStatus(ctx),
    })
  }
  addSearchAllRows(ctx, rows)
  const fileGroup = { heading: 'Files', rows }
  if (files.length) groups.unshift(fileGroup)
  else groups.push(fileGroup)
  return groups.filter((group) => group.rows.length || group.state)
}

function placeRow(ctx: RowContext, place: Place): FindRow {
  return {
    value: `place:${place.id}`,
    icon:
      place.group === 'Pages' ? (
        <ArrowRight className="h-4 w-4" />
      ) : place.group === 'Instance settings' ? (
        <Wrench className="h-4 w-4" />
      ) : (
        <Settings2 className="h-4 w-4" />
      ),
    title: place.title,
    meta: place.off ? `Off · turn it on in ${place.off}` : place.where,
    run: () => {
      // A row of a list opens as its form, as a start does.
      if (place.intent)
        return ctx.go(newIntentHref(place.href, place.intent), true)
      if (place.opens !== 'tags') return ctx.go(place.href)
      ctx.leaving()
      ctx.close(false)
      ctx.onManageTags?.()
    },
  }
}

/**
 * Something to start. Beneath its place, that row already says where it is;
 * on its own, it says where its form opens.
 */
function startRow(ctx: RowContext, start: Start, beneath: boolean): FindRow {
  if (start.id === 'theme') {
    const dark = ctx.resolvedTheme === 'dark'
    return {
      value: 'do:theme',
      icon: dark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />,
      title: dark ? 'Switch to light theme' : 'Switch to dark theme',
      run: () => {
        ctx.leaving()
        return ctx.saveTheme(dark ? 'light' : 'dark')
      },
    }
  }
  return {
    value: `do:${start.id}`,
    icon: START_ICONS[start.id] ?? <Plus className="h-4 w-4" />,
    title: start.title,
    meta: beneath ? undefined : start.where,
    run: () => {
      if (start.opens === 'tags') {
        ctx.leaving()
        ctx.close(false)
        return ctx.onManageTags?.('new')
      }
      const href = startHref(start, {
        pathname: ctx.pathname,
        search: ctx.params.toString(),
      })
      if (href) ctx.go(href, true)
    },
  }
}

/** Long text can open in Paste without being searched. */
function heldRows(ctx: RowContext): FindRow[] {
  const { user, query, trimmed, reason, go, secret } = ctx
  // Long text goes to Paste; text holding a secret as a private paste.
  // (A secret on several lines, or long, is text to keep, not a search.)
  const asText =
    reason === 'long' ||
    (reason === 'secret' &&
      (/\n/.test(trimmed) || trimmed.length > SEARCHABLE_MAX))
  if (!asText || !allows(user, 'createPaste')) return []
  return [
    {
      value: 'do:paste-this',
      icon: <FileText className="h-4 w-4" />,
      title: 'Open this text in Paste',
      meta: secret
        ? `May contain ${secret}. Opens as a private paste.`
        : 'Long text isn’t searched',
      run: () => {
        handOff({ kind: 'text', text: query, private: !!secret })
        go('/dashboard/paste')
      },
    },
  ]
}

/**
 * Words that name a filter become one: in place in the library's field, or by
 * opening Files with it from anywhere else. Not in the overlay over Files,
 * where it would replace the filters of the library behind it.
 */
function filterRows(ctx: RowContext): FindRow[] {
  if (!ctx.canFiles || ctx.reason || (ctx.onFiles && !ctx.inLibrary)) return []
  const { trimmed, filters, narrow, go, suggestions } = ctx
  const current = filters ?? readLibraryFilters(new URLSearchParams())
  return suggestFilters(trimmed, current, suggestions, new Date()).map(
    (suggestion) => ({
      value: `filter:${suggestion.id}`,
      icon: FILTER_ICONS[suggestion.kind],
      title: suggestion.label,
      meta: NARROW_HINTS[suggestion.kind],
      run: () =>
        narrow ? narrow(suggestion.apply) : go(libraryHref(suggestion.apply)),
    })
  )
}

/**
 * Pages, settings and what can be started are the overlay's; the library's
 * field stays with the library.
 */
function placeGroups(ctx: RowContext): FindGroup[] {
  if (ctx.inLibrary) return []
  const { goTo, settings } = listPlaces(ctx.places, ctx.starts, ctx.trimmed)
  const row = (listed: Listed) =>
    listed.start
      ? startRow(ctx, listed.start, listed.beneath)
      : placeRow(ctx, listed.place)
  return [
    { heading: 'Go to', rows: goTo.map(row) },
    { heading: 'Settings', rows: settings.map(row) },
  ]
}

/** A folder opens with the library's filters still on and its words cleared. */
function openFolder(ctx: RowContext, id: string) {
  if (ctx.narrow) return ctx.narrow({ folder: id })
  // Over the folder itself, keep its words too, as Files does for its own row.
  if (ctx.onFiles && id === ctx.params.get('folder')) return ctx.close()
  ctx.go(
    libraryHref({
      ...(ctx.onFiles && readLibraryFilters(new URLSearchParams(ctx.params))),
      folder: id,
      search: '',
      page: 1,
    })
  )
}

function folderRows(ctx: RowContext, folders: FoundFolder[]): FindRow[] {
  // The folder that's open isn't somewhere to go.
  return folders
    .filter((folder) => !(ctx.inLibrary && folder.id === ctx.filters?.folder))
    .map((folder) => ({
      value: `folder:${folder.id}`,
      icon: <Folder className="h-4 w-4" />,
      title: folder.name,
      run: () => openFolder(ctx, folder.id),
    }))
}

function linkRows(ctx: RowContext, links: ShortLink[]): FindRow[] {
  return links.map((link) => ({
    value: `link:${link.id}`,
    icon: <LinkIcon className="h-4 w-4" />,
    title: shortLinkUrl(link.shortCode),
    meta: `→ ${readable(link.targetUrl)} · ${link.clicks} ${link.clicks === 1 ? 'click' : 'clicks'}`,
    // Its sheet, where it's managed; opening it counts no click.
    run: () => ctx.openLink(link.id),
    copy: shortLinkUrl(link.shortCode, window.location.origin),
  }))
}

/**
 * The overlay says it's searching or that it couldn't. The library's grid
 * says both for itself.
 */
function searchStatus({ lookup, retry }: RowContext) {
  if (lookup.state === 'loading' && !lookup.results)
    return (
      <span className="flex items-center gap-2">
        <Loader2 className="h-4 w-4 animate-spin" />
        Searching…
      </span>
    )
  if (lookup.state !== 'failed') return null
  return (
    <span className="flex items-center gap-2 text-destructive">
      <AlertCircle className="h-4 w-4" />
      Couldn’t search.
      <button
        type="button"
        className="underline underline-offset-4"
        onClick={retry}
        // Its own keys: Enter would run a row instead.
        onKeyDown={ownKeys}
      >
        Try again
      </button>
    </span>
  )
}

/** The rows that take the words to every file, when that shows more. */
function addSearchAllRows(ctx: RowContext, rows: FindRow[]) {
  const { trimmed, lookup, filters, narrow, suggestions } = ctx
  // Only an answer to these words says what they'd find: one to earlier
  // words is still in state for a render after the words change.
  const found =
    lookup.state === 'done' && lookup.query === trimmed
      ? lookup.results.files
      : null
  // "All files matching" only when the library has more than is listed,
  // and only for typed words: a link or secret would end up in its address.
  const more = (found?.length ?? 0) >= FIND_LIMIT
  if (ctx.canFiles && !ctx.reason && !ctx.inLibrary && more) {
    const current = ctx.onFiles
      ? readLibraryFilters(new URLSearchParams(ctx.params))
      : null
    rows.push({
      value: 'do:search-files',
      icon: <Search className="h-4 w-4" />,
      title: `All files matching “${trimmed}”`,
      meta: current ? searchScopeChange(current, suggestions) : undefined,
      whole: true,
      run: () => ctx.go(libraryHref({ search: trimmed })),
    })
  }
  // A folder or filter keeps some matches out of the library's grid: one
  // row takes the words to every file, named as the empty library's
  // button for it is. Only when that shows more.
  if (narrow && filters && ctx.keptOut) {
    rows.push({
      value: 'do:search-files',
      icon: <Search className="h-4 w-4" />,
      title: 'Search all files',
      meta: searchScopeChange(filters, suggestions),
      whole: true,
      run: () => narrow({ ...NOTHING_NARROWED, folder: null, search: trimmed }),
    })
  }
}

function searchScopeChange(filters: LibraryFilters, context: NarrowingContext) {
  const leaves =
    filters.folder === UNFILED ? 'Leaves Unfiled' : 'Leaves this folder'
  const filtered = isNarrowed({ ...filters, search: '' })
  if (!filtered) return filters.folder ? leaves : undefined
  const these =
    filterTokens(filters, context, null).length === 1
      ? 'the filter'
      : 'the filters'
  return filters.folder ? `${leaves} and clears ${these}` : `Clears ${these}`
}

function fileRow(
  file: FileType,
  open: (file: FileType) => void,
  /** ⌘/Ctrl+Enter copies its link only for a role that may share it. */
  canCopy: boolean
): FindRow {
  const page = fileUrls(file, { origin: window.location.origin }).page
  return {
    value: `file:${file.id}`,
    // A picture tells three image.png apart better than their names.
    icon: hasThumbnail(file) ? (
      <img
        src={thumbnailLoader({ src: fileUrls(file).thumbnail, width: 64 })}
        alt=""
        loading="lazy"
        className="h-full w-full object-cover"
      />
    ) : (
      <FileTypeIcon file={file} className="h-4 w-4" />
    ),
    title: file.name,
    meta: [
      formatDistanceToNowStrict(new Date(file.uploadedAt), {
        addSuffix: true,
      }),
      formatFileSize(file.size),
      file.visibility === 'PUBLIC' ? 'Public' : 'Private',
      file.hasPassword ? 'Password' : null,
    ]
      .filter(Boolean)
      .join(' · '),
    run: () => open(file),
    copy: canCopy ? page : undefined,
  }
}
