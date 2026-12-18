'use client'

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

import { openLinkSheet } from '@/lib/client/file-sheet'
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
  filterTokens,
  isNarrowed,
  suggestFilters,
} from '@/lib/library/narrowing'
import { shortLinkUrl } from '@/lib/links/schema'
import { type Place } from '@/lib/navigation/places'
import {
  type Listed,
  type Start,
  listPlaces,
  startHref,
} from '@/lib/navigation/starts'
import { allows } from '@/lib/permissions/actions'
import { FIND_LIMIT } from '@/lib/search/contract'
import { formatFileSize } from '@/lib/utils'

import { newIntentHref } from '@/hooks/use-new-intent'

import { ownKeys, rememberFind } from './find-memory'
import type {
  FindGroup,
  FindRow,
  Lookup,
  RowContext,
  SuggestionContext,
} from './use-find'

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

/** Everything typed words can mean, in the order the list shows it. */
export function typedGroups(
  ctx: RowContext,
  {
    lookup,
    canFiles,
    context,
    keptOut,
    origin,
    retry,
    held,
    places,
    starts,
    theme,
  }: {
    lookup: Lookup
    canFiles: boolean
    context: SuggestionContext
    keptOut: boolean
    origin: string
    retry: () => void
    held: Parameters<typeof heldGroups>[1]
    places: Place[]
    starts: Start[]
    theme: ThemeSwitch
  }
): FindGroup[] {
  const groups = [
    ...heldGroups(ctx, held),
    ...filterGroups(ctx, canFiles, context),
    ...placeGroups(ctx, places, starts, theme),
  ]
  if (!ctx.reason) {
    const found = resultGroups(ctx, lookup, origin, retry)
    // Files come first in the overlay.
    if (found.files) groups.unshift(found.files)
    groups.push(...found.rest)
  }
  addSearchAllRows(ctx, groups, { lookup, canFiles, keptOut, context })
  return groups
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
      ctx.onManageTags()
    },
  }
}

/** The theme showing now, and how Find saves the other one. */
interface ThemeSwitch {
  resolved: string | undefined
  save: (themeMode: 'light' | 'dark') => Promise<void>
}

/**
 * Something to start. Beneath its place, that row already says where it is;
 * on its own, it says where its form opens.
 */
function startRow(
  ctx: RowContext,
  start: Start,
  beneath: boolean,
  theme: ThemeSwitch
): FindRow {
  if (start.id === 'theme') {
    const dark = theme.resolved === 'dark'
    return {
      value: 'do:theme',
      icon: dark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />,
      title: dark ? 'Switch to light theme' : 'Switch to dark theme',
      run: () => {
        ctx.leaving()
        return theme.save(dark ? 'light' : 'dark')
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
        return ctx.onManageTags('new')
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
function heldGroups(
  { user, query, trimmed, reason, go }: RowContext,
  { heldTextSecret }: { heldTextSecret: string | null }
): FindGroup[] {
  const groups: FindGroup[] = []
  const privatePaste = allows(user, 'createPaste') && allows(user, 'shareFiles')
  // Long text goes to Paste; text holding a secret only as a private
  // paste (the same rule as the paste card).
  // (A secret on several lines, or long, is text to keep, not a search.)
  const asText =
    reason === 'long' ||
    (reason === 'secret' &&
      (/\n/.test(trimmed) || trimmed.length > SEARCHABLE_MAX))
  const textSecret = asText ? heldTextSecret : null
  if (asText && allows(user, 'createPaste') && (!textSecret || privatePaste))
    groups.push({
      heading: 'Text',
      rows: [
        {
          value: 'do:paste-this',
          icon: <FileText className="h-4 w-4" />,
          title: 'Open this text in Paste',
          meta: textSecret
            ? `May contain ${textSecret}. Opens as a private paste.`
            : 'Long text isn’t searched',
          run: () => {
            handOff({ kind: 'text', text: query, private: !!textSecret })
            go('/dashboard/paste')
          },
        },
      ],
    })
  return groups
}

/**
 * Words that name a filter become one: in place in the library's field, or by
 * opening Files with it from anywhere else. Not in the overlay over Files,
 * where it would replace the filters of the library behind it.
 */
function filterGroups(
  { trimmed, reason, inLibrary, onFiles, filters, narrow, go }: RowContext,
  canFiles: boolean,
  context: SuggestionContext
): FindGroup[] {
  if (!canFiles || reason || !(inLibrary || !onFiles)) return []
  const current = filters ?? readLibraryFilters(new URLSearchParams())
  const suggestions = suggestFilters(trimmed, current, context, new Date())
  if (!suggestions.length) return []
  return [
    {
      heading: 'Filters',
      rows: suggestions.map((suggestion) => ({
        value: `filter:${suggestion.id}`,
        icon: FILTER_ICONS[suggestion.kind],
        title: suggestion.label,
        meta: NARROW_HINTS[suggestion.kind],
        run: () =>
          narrow ? narrow(suggestion.apply) : go(libraryHref(suggestion.apply)),
      })),
    },
  ]
}

/**
 * Pages, settings and what can be started are the overlay's; the library's
 * field stays with the library.
 */
function placeGroups(
  ctx: RowContext,
  places: Place[],
  starts: Start[],
  theme: ThemeSwitch
): FindGroup[] {
  if (ctx.inLibrary) return []
  const { goTo, settings } = listPlaces(places, starts, ctx.trimmed)
  const row = (listed: Listed) =>
    listed.start
      ? startRow(ctx, listed.start, listed.beneath, theme)
      : placeRow(ctx, listed.place)
  return [
    ...(goTo.length ? [{ heading: 'Go to', rows: goTo.map(row) }] : []),
    ...(settings.length
      ? [{ heading: 'Settings', rows: settings.map(row) }]
      : []),
  ]
}

/** The searched files, folders and links, and how the search is going. */
function resultGroups(
  ctx: RowContext,
  lookup: Lookup,
  origin: string,
  retry: () => void
): { files: FindGroup | null; rest: FindGroup[] } {
  const { user, query, inLibrary, onFiles, params, filters, narrow } = ctx
  const rest: FindGroup[] = []
  const results =
    lookup.state === 'done'
      ? lookup.results
      : lookup.state === 'loading'
        ? lookup.previous
        : null
  const files = results?.files ?? []
  const links = results?.links ?? []
  const fileRows = files.map((file) =>
    fileRow(file, ctx.openFile, allows(user, 'shareFiles'))
  )
  // The library's grid shows files as you type, so its field doesn't list
  // them again.
  const filesGroup =
    files.length && !inLibrary ? { heading: 'Files', rows: fileRows } : null
  // The folder that's open isn't somewhere to go.
  const folders = (results?.folders ?? []).filter(
    (folder) => !(inLibrary && folder.id === filters?.folder)
  )
  if (folders.length)
    rest.push({
      heading: 'Folders',
      rows: folders.map((folder) => ({
        value: `folder:${folder.id}`,
        icon: <Folder className="h-4 w-4" />,
        title: folder.name,
        // A folder from either list opens with the library's filters
        // still on and without its words: the field's own, which found
        // the folder, or the ones the library behind the overlay had.
        run: () =>
          narrow
            ? narrow({ folder: folder.id })
            : // Over the folder itself, it's already open, as it is: it
              // keeps its words too, as Files does for its own row.
              onFiles && folder.id === params.get('folder')
              ? ctx.close()
              : ctx.go(
                  libraryHref({
                    ...(onFiles &&
                      readLibraryFilters(new URLSearchParams(params))),
                    folder: folder.id,
                    search: '',
                    page: 1,
                  })
                ),
      })),
    })
  if (links.length && !inLibrary)
    rest.push({
      heading: 'Links',
      rows: links.map((link) => ({
        value: `link:${link.id}`,
        icon: <LinkIcon className="h-4 w-4" />,
        title: `/u/${link.shortCode}`,
        meta: `→ ${readable(link.targetUrl)} · ${link.clicks} ${link.clicks === 1 ? 'click' : 'clicks'}`,
        // Its sheet, where it's managed; opening it counts no click.
        run: () => {
          rememberFind({
            query,
            row: `link:${link.id}`,
            at: Date.now(),
            user: user?.id,
          })
          ctx.leaving()
          ctx.close(false)
          openLinkSheet(link.id)
        },
        copy: shortLinkUrl(link.shortCode, origin),
      })),
    })
  // The overlay says it's searching, or that it couldn't; the library's
  // grid says both for itself.
  const loading = lookup.state === 'loading' && !lookup.previous
  const failed = lookup.state === 'failed'
  if (!inLibrary && (loading || failed))
    rest.push({
      heading: 'Your files and links',
      rows: [],
      state: failed ? (
        <span className="flex items-center gap-2 text-destructive">
          <AlertCircle className="h-4 w-4" aria-hidden="true" />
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
      ) : (
        <span className="flex items-center gap-2">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          Searching…
        </span>
      ),
    })
  return { files: filesGroup, rest }
}

/** Adds `row` to the Files group, or a Files group for it at the end. */
function addFilesRow(groups: FindGroup[], row: FindRow) {
  const files = groups.find((group) => group.heading === 'Files')
  if (files) files.rows.push(row)
  else groups.push({ heading: 'Files', rows: [row] })
}

/** The rows that take the words to every file, when that shows more. */
function addSearchAllRows(
  {
    trimmed,
    reason,
    inLibrary,
    onFiles,
    params,
    filters,
    narrow,
    go,
  }: RowContext,
  groups: FindGroup[],
  {
    lookup,
    canFiles,
    keptOut,
    context,
  }: {
    lookup: Lookup
    canFiles: boolean
    keptOut: boolean
    context: SuggestionContext
  }
) {
  // Only an answer to these words says what they'd find: one to earlier
  // words is still in state for a render after the words change.
  const found =
    lookup.state === 'done' && lookup.query === trimmed
      ? lookup.results.files
      : null
  // "All files matching" only when the library has more than is listed,
  // and only for typed words: a link or secret would end up in its address.
  const more = (found?.length ?? 0) >= FIND_LIMIT
  if (canFiles && !reason && !inLibrary && more) {
    const current = onFiles
      ? readLibraryFilters(new URLSearchParams(params))
      : null
    addFilesRow(groups, {
      value: 'do:search-files',
      icon: <Search className="h-4 w-4" />,
      title: `All files matching “${trimmed}”`,
      meta: current ? searchScopeChange(current, context) : undefined,
      whole: true,
      run: () => go(libraryHref({ search: trimmed })),
    })
  }
  // A folder or filter keeps some matches out of the library's grid: one
  // row takes the words to every file, named as the empty library's
  // button for it is. Only when that shows more.
  if (narrow && filters && keptOut) {
    addFilesRow(groups, {
      value: 'do:search-files',
      icon: <Search className="h-4 w-4" />,
      title: 'Search all files',
      meta: searchScopeChange(filters, context),
      whole: true,
      run: () => narrow({ ...NOTHING_NARROWED, folder: null, search: trimmed }),
    })
  }
}

function searchScopeChange(
  filters: LibraryFilters,
  context: SuggestionContext
) {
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

export function fileRow(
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
