import Link from 'next/link'

import { X } from 'lucide-react'

import { Button } from '@/components/ui/button'

/** Which tips the Upload page shows, before the account hides them. */
export type UploadTipsShown = {
  /** The role can choose upload profiles and the account has none yet. */
  createProfile: boolean
  /** The role can download the screenshot tools. */
  tools: boolean
}

const linkClassName =
  'rounded-sm underline underline-offset-2 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-sm:py-1'

/**
 * What makes uploading automatic, at the foot of an empty Upload page, in
 * one sentence: the screenshot tools and saving choices as a profile.
 * Hiding it is for good.
 */
export function UploadTips({
  shown,
  onHide,
}: {
  shown: UploadTipsShown
  onHide: () => void
}) {
  return (
    <aside
      aria-label="Upload tips"
      className="mt-8 flex max-w-xl items-center gap-1 text-pretty text-xs text-muted-foreground max-sm:mt-6"
    >
      <p>
        {shown.tools && (
          <Link
            href="/dashboard/profile?section=integrations#connections"
            className={linkClassName}
          >
            Set up a screenshot tool
          </Link>
        )}
        {shown.tools && shown.createProfile && ' or '}
        {shown.createProfile && (
          <Link
            href="/dashboard/profile?section=uploads#upload-profiles"
            className={linkClassName}
          >
            {shown.tools ? 'save' : 'Save'} settings as a profile
          </Link>
        )}
        .
      </p>
      <Button
        variant="ghost"
        size="icon"
        className="h-7 w-7 shrink-0"
        aria-label="Hide these tips"
        title="Hide these tips"
        onClick={onHide}
      >
        <X className="h-3.5 w-3.5" aria-hidden="true" />
      </Button>
    </aside>
  )
}
