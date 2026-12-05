'use client'

import { ChevronLeft, ChevronRight } from 'lucide-react'

import { getPaginationRange } from '@/components/dashboard/user-list-utils'
import { Button } from '@/components/ui/button'
import {
  Pagination,
  PaginationContent,
  PaginationItem,
  PaginationLink,
} from '@/components/ui/pagination'

/** Previous, the pages around this one, and Next. */
export function PageControls({
  page,
  pages,
  noun,
  busy = false,
  onPage,
}: {
  page: number
  pages: number
  /** What is paged, for the arrows' names: "Previous files page". */
  noun: string
  /** The arrows wait while a page loads. */
  busy?: boolean
  onPage: (page: number) => void
}) {
  return (
    <Pagination>
      <PaginationContent>
        <PaginationItem>
          <Button
            variant="outline"
            size="icon"
            aria-label={`Previous ${noun} page`}
            onClick={(e: React.MouseEvent<HTMLButtonElement>) => {
              e.preventDefault()
              onPage(page - 1)
            }}
            disabled={page === 1 || busy}
          >
            <ChevronLeft className="h-4 w-4" />
          </Button>
        </PaginationItem>
        {getPaginationRange(page, pages).map((p) => (
          <PaginationItem key={p}>
            <PaginationLink
              href="#"
              onClick={(e: React.MouseEvent<HTMLAnchorElement>) => {
                e.preventDefault()
                onPage(p)
              }}
              isActive={p === page}
            >
              {p}
            </PaginationLink>
          </PaginationItem>
        ))}
        <PaginationItem>
          <Button
            variant="outline"
            size="icon"
            aria-label={`Next ${noun} page`}
            onClick={(e: React.MouseEvent<HTMLButtonElement>) => {
              e.preventDefault()
              onPage(page + 1)
            }}
            disabled={page === pages || busy}
          >
            <ChevronRight className="h-4 w-4" />
          </Button>
        </PaginationItem>
      </PaginationContent>
    </Pagination>
  )
}
