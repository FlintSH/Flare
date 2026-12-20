export type UploadResponse = {
  /** Missing from servers before the Upload page could delete what it sent. */
  id?: string
  url: string
  name: string
  size: number
  type: string
  pageUrl?: string
  copyText?: string
}

const INVALID_RESPONSE_MESSAGE = 'Could not read the upload response.'

function isHttpUrl(value: unknown): value is string {
  if (typeof value !== 'string' || !/^https?:\/\//i.test(value)) return false
  try {
    const parsed = new URL(value)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
  } catch {
    return false
  }
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
}

/** Accept both API envelopes and legacy responses before clearing the queue. */
export function parseUploadResponse(value: unknown): UploadResponse {
  const payload =
    typeof value === 'object' && value !== null && 'data' in value
      ? value.data
      : value
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload))
    throw new Error(INVALID_RESPONSE_MESSAGE)

  const record = payload as Record<string, unknown>
  const { id, url, name, size, type, pageUrl, copyText } = record

  if (
    !isHttpUrl(url) ||
    !isNonEmptyString(name) ||
    typeof size !== 'number' ||
    !Number.isInteger(size) ||
    size < 0 ||
    !isNonEmptyString(type) ||
    (id !== undefined && !isNonEmptyString(id)) ||
    (pageUrl !== undefined && !isHttpUrl(pageUrl)) ||
    (copyText !== undefined && typeof copyText !== 'string')
  ) {
    throw new Error(INVALID_RESPONSE_MESSAGE)
  }

  return {
    ...(id !== undefined && { id }),
    url,
    name,
    size,
    type,
    ...(pageUrl !== undefined && { pageUrl }),
    ...(copyText !== undefined && { copyText }),
  }
}
