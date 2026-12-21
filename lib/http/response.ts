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
