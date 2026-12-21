import { CircleHelp, X } from 'lucide-react'

import { Button } from '@/components/ui/button'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'

import Link from '@/lib/router/link'

/** Which tips the Upload page shows, before the account hides them. */
export type UploadTipsShown = {
  /** The role can choose upload profiles and the account has none yet. */
  createProfile: boolean
  /** The role can download the screenshot tools. */
  tools: boolean
}

const linkClassName =
  'block rounded-sm px-2 py-2 text-sm hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring'

export function UploadTips({
  shown,
  onHide,
}: {
  shown: UploadTipsShown
  onHide: () => void
}) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="mt-2 text-xs text-muted-foreground"
        >
          <CircleHelp className="h-3.5 w-3.5" aria-hidden="true" />
          Upload tips
        </Button>
      </PopoverTrigger>
      <PopoverContent aria-label="Upload tips" className="w-64 p-1">
        {shown.tools && (
          <Link
            href="/dashboard/profile?section=integrations#connections"
            className={linkClassName}
          >
            Set up a screenshot tool
          </Link>
        )}

        {shown.createProfile && (
          <Link
            href="/dashboard/profile?section=uploads#upload-profiles"
            className={linkClassName}
          >
            Save settings as a profile
          </Link>
        )}

        <Button
          variant="ghost"
          size="sm"
          className="w-full justify-start px-2 text-xs text-muted-foreground"
          aria-label="Hide these tips"
          title="Hide these tips"
          onClick={onHide}
        >
          Hide these tips <X className="h-3.5 w-3.5" aria-hidden="true" />
        </Button>
      </PopoverContent>
    </Popover>
  )
}
