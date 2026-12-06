import { useRef } from 'react'

import { ArrowUpDown, CalendarDays } from 'lucide-react'

import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'

import {
  type FileGrouping,
  GROUP_OPTIONS,
  SORT_OPTIONS,
  type SortOption,
} from '@/lib/library/contract'

/** What follows the order on the button once files are grouped. */
const GROUPED: Record<Exclude<FileGrouping, 'none'>, string> = {
  week: 'by week',
  month: 'by month',
  year: 'by year',
}

/** The grouping choices side by side, so the menu fits a phone's screen. */
const GROUP_NAMES: Record<FileGrouping, string> = {
  none: 'None',
  week: 'Week',
  month: 'Month',
  year: 'Year',
}

/**
 * The library's order and its grouping by upload date. Where the date rail
 * has no room beside the grid, also the way to jump to a date.
 */
export function SortMenu({
  sortBy,
  onSortChange,
  groupBy,
  onGroupChange,
  onBrowseByDate,
}: {
  sortBy: SortOption
  onSortChange: (value: SortOption) => void
  groupBy: FileGrouping
  onGroupChange: (value: FileGrouping) => void
  /** Opens the date dialog; null when the order isn't by date. */
  onBrowseByDate: (() => void) | null
}) {
  // Browse by date was chosen: its dialog opens once the menu has closed
  // and handed focus back to the button, where the dialog returns it.
  const browsing = useRef(false)
  const label =
    SORT_OPTIONS.find((option) => option.value === sortBy)?.label ?? sortBy
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="outline"
          aria-label={`Sort files: ${label}${groupBy === 'none' ? '' : `, ${GROUPED[groupBy]}`}`}
          title="Sort and group"
          className="h-11 shrink-0 gap-2 rounded-xl px-3 text-sm font-medium data-[state=open]:bg-accent max-sm:w-11 max-sm:px-0"
        >
          <ArrowUpDown
            className="h-4 w-4 text-muted-foreground"
            aria-hidden="true"
          />
          <span className="hidden sm:inline">{label}</span>
          {groupBy !== 'none' && (
            <span className="hidden font-normal text-muted-foreground lg:inline">
              {GROUPED[groupBy]}
            </span>
          )}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        // A phone's screen is shorter than the menu: it scrolls.
        className="max-h-[var(--radix-dropdown-menu-content-available-height)] w-56 overflow-y-auto overscroll-contain"
        onCloseAutoFocus={() => {
          if (!browsing.current) return
          browsing.current = false
          onBrowseByDate?.()
        }}
      >
        {onBrowseByDate && (
          // Wide screens have the date rail beside the grid instead. First,
          // so a phone shows it without scrolling the menu.
          <div className="min-[1360px]:hidden">
            <DropdownMenuItem
              onSelect={() => {
                browsing.current = true
              }}
            >
              <CalendarDays
                className="text-muted-foreground"
                aria-hidden="true"
              />
              Browse by date…
            </DropdownMenuItem>
            <DropdownMenuSeparator />
          </div>
        )}
        <DropdownMenuLabel>Sort</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={sortBy}
          onValueChange={(value) => onSortChange(value as SortOption)}
        >
          {SORT_OPTIONS.map((option) => (
            <DropdownMenuRadioItem key={option.value} value={option.value}>
              {option.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuLabel>Group by upload date</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          aria-label="Group by upload date"
          value={groupBy}
          onValueChange={(value) => onGroupChange(value as FileGrouping)}
          className="glass-track mx-1 mb-1 flex gap-1 rounded-lg p-1"
          // Side by side, so the side arrows move along the row too.
          onKeyDown={(event) => {
            const step =
              event.key === 'ArrowRight'
                ? 1
                : event.key === 'ArrowLeft'
                  ? -1
                  : 0
            if (!step) return
            const choices = [
              ...event.currentTarget.querySelectorAll<HTMLElement>(
                '[role="menuitemradio"]'
              ),
            ]
            const next =
              choices[choices.indexOf(event.target as HTMLElement) + step]
            if (!next) return
            event.preventDefault()
            next.focus()
          }}
        >
          {GROUP_OPTIONS.map((option) => (
            <DropdownMenuRadioItem
              key={option.value}
              value={option.value}
              // One of a row: the border marks the choice, not a dot.
              className="flex-1 justify-center rounded-md border border-transparent px-1 text-muted-foreground data-[state=checked]:border-primary/50 data-[state=checked]:glass-lens data-[state=checked]:font-medium data-[state=checked]:text-foreground [&>span:first-child]:hidden"
            >
              {GROUP_NAMES[option.value]}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
