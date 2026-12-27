import { type AuditContext, auditContext } from '@/lib/audit/context'
import { getConfig } from '@/lib/config'
import { prisma } from '@/lib/database/prisma'
import { loggers } from '@/lib/logger'

import { type OCRResult, processImageOCRTask } from './processor'

const logger = loggers.ocr

interface OCRTask {
  filePath: string
  fileId: string
  /**
   * Hears how many lines were found, before they are read. Only the request
   * that queues the work hears it; ones that join it don't.
   */
  onLines?: (lines: number) => void
  /**
   * The indexing worker asked, and tries a failed reading again itself, so a
   * failure doesn't queue the file again, as after Pause.
   */
  byIndexer?: boolean
}

/** New on-demand recognitions that may be queued at once, per process. */
export const OCR_QUEUED_REQUEST_LIMIT = 10
/**
 * Requests that may wait for a result at once, per process, including ones
 * that join an image already being read. Each holds a connection for up to
 * the wait limit, so this bounds what OCR can tie up even for one popular image.
 */
export const OCR_WAITING_REQUEST_LIMIT = 30
/**
 * How long an on-demand request waits before answering that recognition is
 * still running. Below common proxy timeouts, such as Cloudflare's 100 seconds.
 */
export const OCR_REQUEST_WAIT_MS = 60_000
/** A failed recognition is not repeated on request until this has passed. */
export const OCR_FAILURE_COOLDOWN_MS = 5 * 60_000
const REMEMBERED_FAILURES = 1_000

export type OCRRequestOutcome =
  | { status: 'done'; result: OCRResult }
  /** Still queued or running when the wait ended; it continues in the background. */
  | { status: 'pending' }
  /** Too many on-demand requests are already waiting. */
  | { status: 'busy' }
  /** The requester's budget for starting recognition is spent. */
  | { status: 'limited'; retryAfterSeconds: number }
  | { status: 'failed-recently'; retryAfterMs: number }
  /** With `joinOnly`: no reading of the file is queued or running. */
  | { status: 'ended' }

/** A spent budget point, or how long to wait when the budget is used up. */
export type OCRAdmission =
  { retryAfterSeconds: number } | { refund: () => void }

interface OCRRequestOptions {
  /**
   * Charges the requester. Called only when this request is about to start
   * new recognition, never when it joins queued work, and refunded if
   * nothing was read because the model isn't there yet.
   */
  admit?: () => OCRAdmission
  waitMs?: number
  /**
   * Only waits on a reading already queued or running, never starts one: a
   * reading that just finished isn't started again.
   */
  joinOnly?: boolean
}

type QueuedTask = OCRTask & {
  audit: Omit<AuditContext, 'pending'>
  onDemand: boolean
  settle: (result: OCRResult) => void
}

class OCRQueue {
  private queue: QueuedTask[] = []
  private busy = false
  // Queued or running work by file, so every caller shares one recognition.
  private inFlight = new Map<string, Promise<OCRResult>>()
  private waitingRequests = 0
  private failures = new Map<string, number>()

  /** Background processing after upload. Resolves once the task is queued. */
  async add(task: OCRTask, force: boolean = false) {
    if (!force) {
      const config = await getConfig()
      if (!config.settings.general.ocr.enabled) {
        logger.debug('OCR processing is disabled in settings, skipping queue', {
          fileId: task.fileId,
        })
        // A manual reading can finish before this background task does.
        await prisma.file.updateMany({
          where: { id: task.fileId, ocrText: null, ocrConfidence: null },
          data: {
            isOcrProcessed: true,
            ocrText: null,
            ocrConfidence: null,
          },
        })
        return
      }
    }

    void this.enqueue(task, false)
  }

  /**
   * Recognition someone asked for. Joins work already queued for the file and
   * shares the queue's single recognition slot with upload processing.
   * Automatic OCR may be disabled; manual extraction stays available.
   */
  async request(
    task: OCRTask,
    { admit, waitMs = OCR_REQUEST_WAIT_MS, joinOnly }: OCRRequestOptions = {}
  ): Promise<OCRRequestOutcome> {
    // Every waiting request holds a place, including ones joining work.
    if (this.waitingRequests >= OCR_WAITING_REQUEST_LIMIT)
      return { status: 'busy' }
    this.waitingRequests++
    try {
      const found = this.workFor(task, admit, joinOnly)
      if (!(found instanceof Promise)) return found

      let timer: ReturnType<typeof setTimeout> | undefined
      const waited = new Promise<'pending'>((resolve) => {
        timer = setTimeout(() => resolve('pending'), waitMs)
      })
      try {
        const outcome = await Promise.race([found, waited])
        return outcome === 'pending'
          ? { status: 'pending' }
          : { status: 'done', result: outcome }
      } finally {
        clearTimeout(timer)
      }
    } finally {
      this.waitingRequests--
    }
  }

  /**
   * The work this request waits for: existing work for the file, or new work
   * it was charged for. Nothing is awaited between the checks, the charge and
   * the queueing, so nobody pays for work they didn't start or for a request
   * the queue then refuses.
   */
  private workFor(
    task: OCRTask,
    admit: OCRRequestOptions['admit'],
    joinOnly?: boolean
  ): Promise<OCRResult> | OCRRequestOutcome {
    const existing = this.inFlight.get(task.fileId)
    if (existing) return existing
    const failedAt = this.failures.get(task.fileId)
    if (failedAt !== undefined) {
      const retryAfterMs = failedAt + OCR_FAILURE_COOLDOWN_MS - Date.now()
      if (retryAfterMs > 0) return { status: 'failed-recently', retryAfterMs }
      this.failures.delete(task.fileId)
    }
    if (joinOnly) return { status: 'ended' }
    const requested = this.queue.filter(({ onDemand }) => onDemand).length
    if (requested >= OCR_QUEUED_REQUEST_LIMIT) return { status: 'busy' }

    const charge = admit?.()
    if (charge && 'retryAfterSeconds' in charge)
      return { status: 'limited', ...charge }
    const work = this.enqueue(task, true)
    if (!charge) return work
    return work.then((result) => {
      if (result.waiting) charge.refund()
      return result
    })
  }

  private enqueue(task: OCRTask, onDemand: boolean): Promise<OCRResult> {
    const existing = this.inFlight.get(task.fileId)
    if (existing) return existing

    let settle!: (result: OCRResult) => void
    const done = new Promise<OCRResult>((resolve) => (settle = resolve))
    this.inFlight.set(task.fileId, done)

    const context = auditContext.getStore()
    this.queue.push({
      ...task,
      audit: context
        ? {
            requestId: context.requestId,
            actorId: context.actorId,
            actorName: context.actorName,
            tokenId: context.tokenId,
          }
        : { actorName: 'System' },
      onDemand,
      settle,
    })
    void this.processQueue()
    return done
  }

  private rememberFailure(fileId: string) {
    this.failures.delete(fileId)
    if (this.failures.size >= REMEMBERED_FAILURES) {
      const oldest = this.failures.keys().next().value
      if (oldest !== undefined) this.failures.delete(oldest)
    }
    this.failures.set(fileId, Date.now())
  }

  private async processQueue() {
    if (this.busy) return
    this.busy = true
    for (;;) {
      const task = this.queue.shift()
      if (!task) break

      let result: OCRResult
      try {
        result = await auditContext.run(task.audit, () =>
          processImageOCRTask(task)
        )
      } catch (error) {
        logger.error(`OCR processing failed for file ${task.filePath}`, error, {
          fileId: task.fileId,
        })
        result = { success: false, error: 'OCR processing failed' }
      }

      if (result.success) this.failures.delete(task.fileId)
      // Waiting for the model says nothing about the image.
      else if (!result.waiting) this.rememberFailure(task.fileId)
      this.inFlight.delete(task.fileId)
      task.settle(result)
    }

    this.busy = false
  }
}

export const ocrQueue = new OCRQueue()

export type { OCRTask }
