import { setTimeout as sleep } from 'node:timers/promises'

import { recordAudit } from '@/lib/audit'
import { getConfig } from '@/lib/config'
import { prisma } from '@/lib/database/prisma'
import { utc } from '@/lib/database/utc'
import { Unreadable } from '@/lib/files/stored-image'
import { loggers } from '@/lib/logger'
import { applyPendingOcrTags } from '@/lib/tags/ocr'

import { OCR_MODEL, ensureOcrModel, ocrModelUsable } from './model'
import type { OCRTask } from './queue'
import { recognizeStoredImage } from './recognizer'

const logger = loggers.ocr

export async function processImageOCRTask({
  filePath,
  fileId,
  onLines,
  byIndexer,
}: OCRTask): Promise<OCRResult> {
  // Not a reading of the image: the file stays unread, and waits in the
  // indexing queue to be read once the model is there. The indexer already
  // has a request and keeps it unless Pause took it away.
  if (!(await ocrModelUsable())) {
    if (!byIndexer) await askWorker(fileId)
    return { success: false, error: NO_MODEL, waiting: true }
  }
  try {
    // The first image read on a new installation waits for the download.
    await ensureOcrModel()
  } catch (error) {
    logger.warn('OCR model unavailable; the image waits for it', {
      fileId,
      error: error instanceof Error ? error.message : String(error),
    })
    if (!byIndexer) await askWorker(fileId)
    return { success: false, error: NO_MODEL, waiting: true }
  }
  const file = await prisma.file.findUnique({
    where: { id: fileId },
    select: { name: true, userId: true },
  })
  if (!file)
    return { success: false, error: 'The file was deleted', unreadable: true }
  const target = {
    category: 'ocr',
    targetType: 'file',
    targetId: fileId,
    targetName: file.name,
  }
  await recordAudit({
    ...target,
    action: 'ocr.started',
    details: { ownerId: file.userId },
  })
  try {
    const read = await recognizeStoredImage(filePath, onLines)
    const { confidence, lines } = read
    const text = read.text.trim()

    await prisma.file.update({
      where: { id: fileId },
      data: {
        ocrText: text,
        ocrConfidence: confidence,
        ocrModel: OCR_MODEL.id,
        // A request to read it again is answered, however it was read.
        ocrQueued: false,
        isOcrProcessed: true,
        ocrTagsPendingAt: new Date(),
      },
    })

    // A failed attempt leaves durable work for the worker or the next OCR request.
    await applyPendingOcrTags(fileId)

    await recordAudit({
      ...target,
      action: 'ocr.completed',
      details: { confidence, textLength: text.length, model: OCR_MODEL.id },
    })

    logger.info('OCR processing completed', {
      filePath,
      fileId,
      confidence,
      lines,
      textLength: text.length,
    })
    return { success: true, text, confidence }
  } catch (error) {
    // Deleted while it was read: nothing is wrong, and nothing is left to
    // record or to try again. A deletion removes the bytes just before the
    // record, so when they couldn't be read, it looks again a second later.
    let kept = await isKept(fileId)
    if (kept && !(error instanceof Unreadable)) {
      await sleep(1000)
      kept = await isKept(fileId)
    }
    if (!kept)
      return { success: false, error: 'The file was deleted', unreadable: true }

    await recordAudit({
      ...target,
      action: 'ocr.failed',
      outcome: 'failure',
      details: { reason: 'Image recognition or storage access failed' },
    })
    logger.error(`OCR processing failed for file ${filePath}`, error, {
      fileId,
    })

    // Text read earlier, by an older model, stays until a new reading
    // replaces it.
    await prisma.file.updateMany({
      where: { id: fileId, ocrText: null, ocrConfidence: null },
      data: { isOcrProcessed: true, ocrText: null },
    })
    // A reason that may pass, such as storage being away: the indexing
    // worker tries it again. Its own readings it tries again itself.
    if (!byIndexer && !(error instanceof Unreadable))
      await askWorker(fileId).catch((queueError) =>
        logger.warn('Could not queue a failed OCR reading again', {
          fileId,
          error: queueError,
        })
      )

    return {
      success: false,
      error: error instanceof Error ? error.message : 'OCR processing failed',
      unreadable: error instanceof Unreadable,
    }
  }
}

/** Whether the file still exists. A lookup that fails doesn't hide the error. */
function isKept(id: string) {
  return prisma.file
    .findUnique({ where: { id }, select: { id: true } })
    .then(Boolean, () => true)
}

const NO_MODEL = 'The OCR model is not downloaded yet'

/**
 * Asks the indexing worker for the file's text, for a reading that waits for
 * the model or failed for a reason that may pass. With background OCR off
 * the worker reads no text, so the file isn't queued; whoever asked tries
 * again.
 */
async function askWorker(fileId: string) {
  const config = await getConfig()
  if (config.settings.general.ocr.enabled) {
    // Asks the worker for its text, as Index existing files does, in one
    // write: a file already waiting keeps its place.
    await prisma.$executeRaw`
      UPDATE "File" SET "ocrQueued" = true,
        "searchIndexPendingAt" = COALESCE("searchIndexPendingAt", ${utc(new Date())})
      WHERE id = ${fileId}
    `
  }
}

export interface OCRResult {
  success: boolean
  text?: string
  confidence?: number
  error?: string
  /** The bytes can't be read as an image, so reading again won't help. */
  unreadable?: boolean
  /** Nothing was read: the model isn't there yet, and the file waits for it. */
  waiting?: boolean
}
