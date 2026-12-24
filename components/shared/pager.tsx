import { Button } from '@/components/ui/button'

/** Previous, "Page 2 of 7" and Next. */
export function Pager({
  label,
  page,
  pages,
  busy,
  onPage,
}: {
  /** What is paged, read to screen readers. */
  label: string
  page: number
  pages: number
  busy: boolean
  onPage: (page: number) => void
}) {
  return (
    <nav
      aria-label={label}
      className="flex items-center justify-between gap-3 text-sm"
    >
      <Button
        variant="outline"
        size="sm"
        disabled={page <= 1 || busy}
        onClick={() => onPage(page - 1)}
      >
        Previous
      </Button>
      <span className="text-muted-foreground">
        Page {page} of {pages}
      </span>
      <Button
        variant="outline"
        size="sm"
        disabled={page >= pages || busy}
        onClick={() => onPage(page + 1)}
      >
        Next
      </Button>
    </nav>
  )
}
