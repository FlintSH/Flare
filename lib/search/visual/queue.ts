import { Prisma } from '@prisma/client'

import type { FlareConfig } from '@/lib/config'
import { prisma } from '@/lib/database/prisma'
import { OCR_MODEL } from '@/lib/ocr/model'

import { VISUAL_MODEL } from './model'

/** Image and video files visual search reads: not SVG. */
export const VISUAL_FILES = Prisma.sql`(
  (f."mimeType" LIKE 'image/%' AND f."mimeType" <> 'image/svg+xml')
  OR f."mimeType" LIKE 'video/%'
)`

/** Images OCR reads: not SVG. */
export const TEXT_IMAGES = Prisma.sql`(
  f."mimeType" LIKE 'image/%' AND f."mimeType" <> 'image/svg+xml'
)`

/**
 * Images whose text the current model hasn't read: never read, couldn't be,
 * or read by an older model.
 */
export const TEXT_NOT_CURRENT = Prisma.sql`(
  ${TEXT_IMAGES} AND f."ocrModel" IS DISTINCT FROM ${OCR_MODEL.id}
)`

// Files with nothing read last time are tried again: ffmpeg may have been
// missing, or storage away.
export const WITHOUT_VECTORS = Prisma.sql`NOT EXISTS (
  SELECT 1 FROM "FileVisualIndex" v
  WHERE v."fileId" = f.id AND v.model = ${VISUAL_MODEL.id} AND v.frames > 0
)`

type Switches = Pick<FlareConfig['settings']['general'], 'ocr' | 'visualSearch'>

/**
 * Files waiting for work that is switched on, or being indexed now. Work for
 * a switch that is off stays queued, unclaimed and uncounted, until it's on.
 */
export function waitingFor({ ocr, visualSearch }: Switches) {
  return Prisma.sql`(f."searchIndexPendingAt" IS NOT NULL AND (
    (${ocr.enabled} AND f."ocrQueued" AND ${TEXT_NOT_CURRENT})
    OR (${visualSearch.enabled} AND ${VISUAL_FILES} AND ${WITHOUT_VECTORS})
  ))`
}

export async function countWaiting(switches: Switches) {
  const [{ count }] = await prisma.$queryRaw<{ count: bigint }[]>(
    Prisma.sql`SELECT count(*) FROM "File" f WHERE ${waitingFor(switches)}`
  )
  return Number(count)
}
