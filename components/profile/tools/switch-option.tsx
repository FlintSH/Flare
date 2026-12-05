'use client'

import type { ReactNode } from 'react'

import Image from 'next/image'

import {
  FormControl,
  FormDescription,
  FormItem,
  FormLabel,
} from '@/components/ui/form'
import { Switch } from '@/components/ui/switch'

/** One on/off option in a tool's settings list, inside its `FormField`. */
export function SwitchOption({
  icon,
  label,
  description,
  checked,
  onCheckedChange,
}: {
  icon: ReactNode
  label: string
  description: string
  checked: boolean
  onCheckedChange: (checked: boolean) => void
}) {
  return (
    <FormItem className="flex items-center justify-between p-3">
      <div className="flex gap-3 items-center">
        {icon}
        <div className="space-y-0.5">
          <FormLabel className="text-sm">{label}</FormLabel>
          <FormDescription className="text-xs">{description}</FormDescription>
        </div>
      </div>
      <FormControl>
        <Switch checked={checked} onCheckedChange={onCheckedChange} />
      </FormControl>
    </FormItem>
  )
}

/** A desktop's logo beside its option, drawn at 20px. */
export function OptionLogo({ src, alt }: { src: string; alt: string }) {
  return (
    <div className="relative w-5 h-5 flex-shrink-0">
      <Image src={src} alt={alt} fill sizes="20px" className="object-contain" />
    </div>
  )
}
