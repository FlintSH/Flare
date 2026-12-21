/** Bodies up to this size are read to learn the length a HEAD answer declares. */
const MEASURED_BODY_BYTES = 64 * 1024
/** A body still arriving after this long is reported as a stream. */
const MEASURE_MS = 1000

/**
 * The answer to a HEAD request made from the GET response: the same status
 * and headers, no body. The body is cancelled so a stream behind it stops.
 *
 * A bodiless response with neither `Content-Length` nor `Transfer-Encoding`
 * goes out as `Content-Length: 0` on Bun, which is not what GET sends. So the
 * answer keeps a declared `Content-Length`, measures a short body, and
 * reports `Transfer-Encoding: chunked` for a long or streamed one, as GET
 * would send it (RFC 9112 §6.1 allows that header on HEAD).
 */
export async function headResponse(response: Response): Promise<Response> {
  const body = response.body
  if (!body) return response
  const headers = new Headers(response.headers)
  if (!headers.has('Content-Length') && !headers.has('Transfer-Encoding')) {
    const length = await measuredLength(body)
    if (length === null) headers.set('Transfer-Encoding', 'chunked')
    else headers.set('Content-Length', String(length))
  } else {
    void body.cancel().catch(() => {})
  }
  return new Response(null, {
    status: response.status,
    statusText: response.statusText,
    headers,
  })
}

/**
 * The byte length of `body` if it ends within the measured size and time,
 * else null.
 */
async function measuredLength(
  body: ReadableStream<Uint8Array>
): Promise<number | null> {
  const reader = body.getReader()
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), MEASURE_MS)
  })
  let length = 0
  try {
    for (;;) {
      const next = await Promise.race([reader.read(), late])
      if (!next) return null
      if (next.done) return length
      length += next.value.byteLength
      if (length > MEASURED_BODY_BYTES) return null
    }
  } catch {
    return null
  } finally {
    clearTimeout(timer)
    void reader.cancel().catch(() => {})
  }
}
