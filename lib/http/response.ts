import type { PaginationMeta } from '@/types/dto/api-responses'

export function apiResponse<T>(data: T): Response {
  return rawJsonResponse(JSON.stringify({ data, success: true }))
}

export function paginatedResponse<T>(
  data: T,
  pagination: PaginationMeta
): Response {
  return rawJsonResponse(JSON.stringify({ data, pagination, success: true }))
}

/** Sends pre-serialized JSON with its exact UTF-8 Content-Length. */
export function rawJsonResponse(json: string, status = 200): Response {
  return new Response(json, {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Content-Length': String(Buffer.byteLength(json, 'utf8')),
    },
  })
}

/**
 * A plain-text answer, such as an error a person may open directly. The type
 * is set on the headers: under Bun a string body's implied type is lost when
 * middleware copies the response.
 */
export function textResponse(
  text: string,
  status: number,
  headers: Record<string, string> = {}
): Response {
  return new Response(text, {
    status,
    headers: { 'Content-Type': 'text/plain; charset=utf-8', ...headers },
  })
}
