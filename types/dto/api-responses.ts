export interface PaginationMeta {
  /** First image's zero-based position; the anchor's position for empty results. */
  offset?: number
  total: number
  pageCount: number
  page: number
  limit: number
}
