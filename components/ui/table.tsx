import * as React from 'react'

import { styled } from '@/components/ui/styled'

import { cn } from '@/lib/utils'

function Table({ className, ...props }: React.ComponentProps<'table'>) {
  return (
    <div className="relative w-full overflow-auto">
      <table
        className={cn('w-full caption-bottom text-sm', className)}
        {...props}
      />
    </div>
  )
}

const TableHeader = styled('thead', '[&_tr]:border-b')

const TableBody = styled('tbody', '[&_tr:last-child]:border-0')

const TableRow = styled(
  'tr',
  'border-b transition-colors hover:bg-muted/50 data-[state=selected]:bg-muted'
)

const TableHead = styled(
  'th',
  'h-10 px-2 text-left align-middle font-semibold text-muted-foreground [&:has([role=checkbox])]:pr-0 [&>[role=checkbox]]:translate-y-[2px]'
)

const TableCell = styled(
  'td',
  'p-2 align-middle [&:has([role=checkbox])]:pr-0 [&>[role=checkbox]]:translate-y-[2px]'
)

export { Table, TableHeader, TableBody, TableHead, TableRow, TableCell }
