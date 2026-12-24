import type { ReactNode, Ref } from 'react'

import { Plus } from 'lucide-react'

import { Button } from '@/components/ui/button'
import {
  CardDescription,
  CardHeader,
  cardTitleClassName,
} from '@/components/ui/card'
import { DialogTrigger } from '@/components/ui/dialog'

/** A card's title and description, with its actions at the top right. */
export function ActionCardHeader({
  title,
  description,
  children,
}: {
  title: string
  description: ReactNode
  children?: ReactNode
}) {
  return (
    <CardHeader className="flex flex-col gap-3 space-y-0 sm:flex-row sm:items-start sm:justify-between">
      <div className="min-w-0 space-y-1.5">
        <h3 className={cardTitleClassName}>{title}</h3>
        <CardDescription>{description}</CardDescription>
      </div>
      {children}
    </CardHeader>
  )
}

/** The outline button that opens the card's dialog to add something. */
export function AddTrigger({
  disabled,
  buttonRef,
  children,
}: {
  disabled?: boolean
  buttonRef?: Ref<HTMLButtonElement>
  children: ReactNode
}) {
  return (
    <DialogTrigger asChild>
      <Button
        ref={buttonRef}
        variant="outline"
        className="shrink-0 self-start"
        disabled={disabled}
      >
        <Plus />
        {children}
      </Button>
    </DialogTrigger>
  )
}
