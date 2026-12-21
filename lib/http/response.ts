import type {
  ApiResponse,
  PaginatedApiResponse,
  PaginationMeta,
} from '@/types/dto/api-responses'

export function apiResponse<T>(data: T): Response {
  const body: ApiResponse<T> = {
    data,
    success: true,
  }
  return Response.json(body)
}

export function paginatedResponse<T>(
  data: T,
  pagination: PaginationMeta
): Response {
  const body: PaginatedApiResponse<T> = {
    data,
    pagination,
    success: true,
  }
  return Response.json(body)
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
