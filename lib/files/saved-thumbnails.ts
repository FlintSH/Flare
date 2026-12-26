import { viaDirectPool } from '@/lib/database/pg'
import { prisma } from '@/lib/database/prisma'
import { loggers } from '@/lib/logger'

const logger = loggers.files

/** Wider copies are rare and large, so they are made again after a restart. */
export const MAX_SAVED_WIDTH = 828
/** Most copies are under 100 KB; only a very tall picture's isn't. */
const MAX_SAVED_BYTES = 256 * 1024

type Row = { image: Uint8Array }

/** The copy an earlier request saved, or null. */
export async function savedThumbnail(
  file: { id: string; path: string },
  width: number
): Promise<Buffer | null> {
  const { id, path } = file
  try {
    const row = await viaDirectPool<Row | null>(
      async (query) =>
        (
          await query<Row>(
            'SELECT "image" FROM "Thumbnail" WHERE "fileId" = $1 AND "width" = $2 AND "path" = $3',
            [id, width, path]
          )
        )[0] ?? null,
      () =>
        prisma.thumbnail.findUnique({
          where: { fileId_width: { fileId: id, width }, path },
          select: { image: true },
        })
    )
    if (!row) return null
    const { buffer, byteOffset, byteLength } = row.image
    return Buffer.from(buffer, byteOffset, byteLength)
  } catch (error) {
    logger.debug('Saved thumbnail could not be read', { fileId: id, error })
    return null
  }
}

/** Saves a copy for every process and restart. */
export async function saveThumbnail(
  file: { id: string; path: string },
  width: number,
  thumbnail: Buffer
) {
  if (thumbnail.length > MAX_SAVED_BYTES) return
  const data = { path: file.path, image: new Uint8Array(thumbnail) }
  try {
    await prisma.thumbnail.upsert({
      where: { fileId_width: { fileId: file.id, width } },
      create: { fileId: file.id, width, ...data },
      update: data,
    })
  } catch (error) {
    // The file was deleted meanwhile, or the database is away.
    logger.debug('Thumbnail could not be saved', { fileId: file.id, error })
  }
}
