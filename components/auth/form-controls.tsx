import type { ComponentProps } from 'react'

import { Icons } from '@/components/shared/icons'
import { Button, type ButtonProps } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

export function AuthField({
  name,
  id = name,
  label,
  children,
  ...props
}: ComponentProps<typeof Input> & { name: string; label: string }) {
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        name={name}
        required
        className="h-11 bg-background/50 focus:bg-background transition-colors"
        {...props}
      />
      {children}
    </div>
  )
}

/** All actions are disabled together, but only the one in progress spins. */
export function AuthButton({
  pending,
  children,
  ...props
}: ButtonProps & { pending: string | false }) {
  return (
    <Button className="h-11 w-full" {...props}>
      {pending ? (
        <>
          <Icons.spinner className="animate-spin" />
          {pending}
        </>
      ) : (
        children
      )}
    </Button>
  )
}
