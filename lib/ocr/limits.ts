import type { OCRAdmission } from './queue'

/**
 * Recognitions one requester can start per window. Cached results and joining
 * work already queued for a file are free. Per process, like Flare's other
 * in-memory limits; a restart clears it.
 */
export const OCR_REQUESTS_PER_WINDOW = 20
export const OCR_REQUEST_WINDOW_SECONDS = 10 * 60

/** Each requester's window, the one that ends first at the front. */
const windows = new Map<string, { used: number; endsAt: number }>()

/**
 * Spend one recognition from the requester's budget. Returns how long to wait
 * when the budget is spent, or a way to give the point back.
 */
export function takeOcrRequest(requester: string): OCRAdmission {
  const now = Date.now()
  for (const [key, { endsAt }] of windows) {
    if (endsAt > now) break
    windows.delete(key)
  }
  let window = windows.get(requester)
  if (!window) {
    window = { used: 0, endsAt: now + OCR_REQUEST_WINDOW_SECONDS * 1000 }
    windows.set(requester, window)
  }
  if (window.used >= OCR_REQUESTS_PER_WINDOW)
    return { retryAfterSeconds: Math.ceil((window.endsAt - now) / 1000) }
  window.used++
  return { refund: () => void window.used-- }
}
