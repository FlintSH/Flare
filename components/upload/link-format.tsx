import { ChevronDown } from 'lucide-react'

import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'

import {
  LINK_FORMATS,
  LINK_FORMAT_NAMES,
  type LinkFormat,
  isLinkFormat,
} from '@/lib/uploads/link-formats'

import { useStoredValue } from '@/hooks/use-stored-value'

/** What Copy gives, remembered in this browser. */
export function useLinkFormat() {
  const [saved, save] = useStoredValue('flare:upload-link-format')
  const format: LinkFormat = isLinkFormat(saved) ? saved : 'link'
  return [format, save as (next: LinkFormat) => void] as const
}

const DESCRIPTIONS: Record<LinkFormat, string> = {
  link: 'Share page with chat preview',
  direct: 'Raw file for embedding',
  markdown: 'Embeds images and links other files',
}

export function LinkFormatMenu({
  format,
  onChange,
  attached,
}: {
  format: LinkFormat
  onChange: (format: LinkFormat) => void
  /** The second half of a Copy button, joined to it. */
  attached?: boolean
}) {
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button
          variant={attached ? 'default' : 'ghost'}
          size={attached ? 'default' : 'sm'}
          className={
            attached
              ? 'gap-1 rounded-l-none border-0 border-l border-l-primary-foreground/25 px-2 font-normal focus-visible:z-10'
              : 'gap-1 px-2 text-muted-foreground data-[state=open]:bg-accent'
          }
          aria-label={`Copy as: ${LINK_FORMAT_NAMES[format]}`}
        >
          {LINK_FORMAT_NAMES[format]}
          <ChevronDown className="h-3.5 w-3.5" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
          Copy as
        </DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={format}
          onValueChange={(next) => {
            if (isLinkFormat(next)) onChange(next)
          }}
        >
          {LINK_FORMATS.map((choice) => (
            <DropdownMenuRadioItem
              key={choice}
              value={choice}
              className="items-start"
            >
              <span>
                <span className="block font-medium">
                  {LINK_FORMAT_NAMES[choice]}
                </span>
                <span className="mt-0.5 block text-xs text-muted-foreground">
                  {DESCRIPTIONS[choice]}
                </span>
              </span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
