import * as React from 'react'

import * as TabsPrimitive from '@radix-ui/react-tabs'

import { styled } from '@/components/ui/styled'

import { cn } from '@/lib/utils'

const Tabs = TabsPrimitive.Root

const TabsList = styled(
  TabsPrimitive.List,
  // The app's one segmented style (also the library's folder scope and
  // the appearance sections): no track, the selected item a filled pill.
  'inline-flex items-center justify-center gap-1 rounded-lg text-muted-foreground'
)

function TabsTrigger({
  className,
  ...props
}: React.ComponentProps<typeof TabsPrimitive.Trigger>) {
  return (
    <TabsPrimitive.Trigger
      data-flare-control=""
      className={cn(
        'inline-flex h-8 items-center justify-center whitespace-nowrap rounded-md px-3 text-sm font-medium transition-colors hover:bg-accent hover:text-accent-foreground disabled:pointer-events-none disabled:opacity-50 data-[state=active]:bg-secondary data-[state=active]:text-foreground',
        className
      )}
      {...props}
    />
  )
}

const TabsContent = styled(TabsPrimitive.Content, 'mt-2')

export { Tabs, TabsList, TabsTrigger, TabsContent }
