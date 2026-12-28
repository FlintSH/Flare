import type { Prisma } from '@prisma/client'

import type { AppearanceDocument } from '@/lib/customization/schema'
import type { FileAccessResult } from '@/lib/files/access'
import { expiryPassed } from '@/lib/files/expiry-notice'
import { fileKind } from '@/lib/files/file-kind'
import { VIDEO_POSTER_SIZE, fileUrls, thumbnailLoader } from '@/lib/files/urls'
import { formatFileSize } from '@/lib/utils'

import { type EmbedCard, embedFileLabel, renderEmbedCard } from './card'
import type { Crawler } from './crawlers'
import {
  type EmbedMode,
  type PersonalEmbed,
  embedLayout,
  resolveEmbedSettings,
} from './defaults'
import type { EmbedDocument, EmbedMedia } from './document'

/** What a preview reads from the file and its owner. */
export const embedFileFields = {
  id: true,
  name: true,
  urlPath: true,
  path: true,
  mimeType: true,
  size: true,
  visibility: true,
  password: true,
  userId: true,
  views: true,
  uploadedAt: true,
  uploadOptions: true,
  user: { select: { name: true, preferences: true } },
} satisfies Prisma.FileSelect

export type EmbedFileRow = Prisma.FileGetPayload<{
  select: typeof embedFileFields
}>

// The formats preview apps show. Anything else gets the card without media,
// rather than a tag an app may reject the whole preview over.
const IMAGE_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/avif',
  'image/apng',
])
const VIDEO_TYPES = new Set(['video/mp4', 'video/webm', 'video/quicktime'])

/**
 * Shown until a video plays when Flare has no frame of the video itself, as
 * on a server without ffmpeg. Apps only play a video that has a picture.
 */
export const VIDEO_POSTER_PATH = '/video-poster.png'
/** The generic poster's size, which apps also take for the video's shape. */
const GENERIC_POSTER_SIZE = { width: 1920, height: 1080 }

export interface FileEmbedRequest {
  file: EmbedFileRow
  /** The link's first segment as requested: the owner's URL ID or vanity ID. */
  ownerId: string
  /** The owner's own embed while they may have one; see `ownerEmbed`. */
  personal: PersonalEmbed | null
  access: FileAccessResult
  /** The query password, which media links keep only when it granted access. */
  password?: string | null
  /** Where the request reached Flare, for absolute URLs. */
  origin: string
  appearance: AppearanceDocument
  /** Whether storage hands out its own, expiring, URLs. */
  signedStorage: boolean
  /**
   * The size of a video's own frame, which its preview shows, or null when
   * there is none to show: see `videoPoster`.
   */
  videoFrame?: { width: number; height: number } | null
  /** The preview fetcher asking, or null for the share page itself. */
  crawler: Crawler | null
}

export type FileEmbed =
  | { kind: 'missing' }
  /** Send the crawler to the bytes, so the app shows them on their own. */
  | { kind: 'redirect'; location: string }
  | { kind: 'document'; document: EmbedDocument }

function media(
  { file, appearance, signedStorage, videoFrame }: FileEmbedRequest,
  password: string | null | undefined,
  origin: string
): EmbedMedia | null {
  const { kind } = fileKind(file)
  if (kind === 'image' && IMAGE_TYPES.has(file.mimeType)) {
    const urls = fileUrls(file, { origin, password })
    return {
      kind: 'image',
      url: urls.raw,
      type: file.mimeType,
      alt: embedFileLabel(file, appearance.sharing),
    }
  }
  if (kind === 'video' && VIDEO_TYPES.has(file.mimeType)) {
    const urls = fileUrls(file, { origin, password })
    // A signed storage URL would expire inside a preview an app keeps; the
    // media address signs a new one each time it is asked.
    const stream = signedStorage ? urls.media : urls.raw
    return {
      kind: 'video',
      url: stream,
      type: file.mimeType,
      ...(videoFrame
        ? {
            poster: thumbnailLoader({
              src: urls.thumbnail,
              width: VIDEO_POSTER_SIZE,
            }),
            width: videoFrame.width,
            height: videoFrame.height,
          }
        : { poster: `${origin}${VIDEO_POSTER_PATH}`, ...GENERIC_POSTER_SIZE }),
    }
  }
  if (kind === 'audio') {
    const urls = fileUrls(file, { origin, password })
    const stream = signedStorage ? urls.media : urls.raw
    return { kind: 'audio', url: stream, type: file.mimeType }
  }
  return null
}

// Discord shows no preview at all for a page with a longer URL in it.
const URL_LIMIT = 2048

function oembedUrl(origin: string, page: string) {
  const url = `${origin}/api/oembed?${new URLSearchParams({ url: page, format: 'json' })}`
  return url.length <= URL_LIMIT ? url : null
}

/** The card for one file, as its owner or the instance wrote it. */
export function fileEmbedCard(
  file: EmbedFileRow,
  appearance: AppearanceDocument,
  personal: PersonalEmbed | null
): { mode: EmbedMode; card: EmbedCard } {
  const { mode, card } = resolveEmbedSettings(appearance.sharing, personal)
  return {
    mode,
    card: renderEmbedCard(
      card,
      {
        name: file.name,
        size: formatFileSize(file.size),
        mimeType: file.mimeType,
        uploader: file.user.name || 'Anonymous',
        uploadedAt: file.uploadedAt,
        views: file.views,
      },
      appearance
    ),
  }
}

/**
 * How one file previews for whoever asked. Nothing about a private file is
 * told, and a file behind a password says only that it is protected.
 */
export function fileEmbed(request: FileEmbedRequest): FileEmbed {
  const { file, ownerId, personal, access, origin, crawler } = request
  // Metadata is public even on an owner's share page. A file can also expire
  // between the initial access check and the arrival of its video frame.
  if (
    file.visibility !== 'PUBLIC' ||
    expiryPassed(file.uploadOptions) ||
    (!access.allowed && access.reason === 'private')
  )
    return { kind: 'missing' }

  const { appearance } = request
  const { brand } = appearance
  const storedId = file.urlPath.split('/')[1] ?? ''
  const owner = {
    urlId: storedId,
    vanityId: ownerId !== storedId ? ownerId : null,
  }
  const url = fileUrls(file, { origin, owner }).page

  // A stale query on a public link, or one an owner opened, was never checked.
  const password =
    access.allowed && file.password && !access.isOwner && !access.canModerate
      ? request.password
      : null
  if (!access.allowed || (file.password && !password)) {
    return {
      kind: 'document',
      document: {
        url,
        card: {
          siteName: '',
          author: '',
          title: `Protected file - ${brand.name}`,
          description: 'This file is protected.',
          color: '',
        },
        media: null,
        oembed: null,
        locked: true,
      },
    }
  }

  const { mode, card } = fileEmbedCard(file, appearance, personal)
  const shown = media(request, password, origin)
  const layout = embedLayout(
    mode,
    shown?.kind ?? null,
    crawler?.bareImages === true
  )
  if (layout === 'media')
    // Relative, so it holds whatever address the crawler came in by.
    return { kind: 'redirect', location: fileUrls(file, { password }).raw }

  if (layout === 'player' && shown)
    // As close to the video alone as a page allows: its player and a title.
    return {
      kind: 'document',
      document: {
        url,
        card: { ...card, siteName: '', author: '', description: '', color: '' },
        media: shown,
        oembed: null,
      },
    }

  return {
    kind: 'document',
    document: {
      url,
      card: {
        ...card,
        description:
          card.description ||
          (crawler?.needsDescription ? brand.tagline || brand.name : ''),
      },
      media: shown,
      // The author line is all an app reads from it that tags can't say, and
      // it only answers for files anyone may open.
      oembed: card.author && !file.password ? oembedUrl(origin, url) : null,
    },
  }
}
