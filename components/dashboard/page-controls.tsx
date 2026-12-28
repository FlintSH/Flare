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
  const goTo = (target: number) => (event: React.MouseEvent) => {
    event.preventDefault()
    onPage(target)
  }
  const arrow = (direction: 'Previous' | 'Next') => {
    const previous = direction === 'Previous'
    const Icon = previous ? ChevronLeft : ChevronRight
    return (
      <PaginationItem>
        <Button
          variant="outline"
          size="icon"
          aria-label={`${direction} ${noun} page`}
          onClick={goTo(previous ? page - 1 : page + 1)}
          disabled={page === (previous ? 1 : pages) || busy}
        >
          <Icon className="h-4 w-4" />
        </Button>
      </PaginationItem>
    )
  }
  return (
    <Pagination>
      <PaginationContent>
        {arrow('Previous')}
        {getPaginationRange(page, pages).map((p) => (
          <PaginationItem key={p}>
            <PaginationLink href="#" onClick={goTo(p)} isActive={p === page}>
              {p}
            </PaginationLink>
          </PaginationItem>
        ))}
        {arrow('Next')}
      </PaginationContent>
    </Pagination>
  )
}
