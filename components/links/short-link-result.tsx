import { ToastAction } from '@/components/ui/toast'

import { copyText } from '@/lib/client/clipboard'
import { openLinkSheet } from '@/lib/client/file-sheet'
import type { shortenAndCopy } from '@/lib/client/give'

import { toast } from '@/hooks/use-toast'

/** Retry only the clipboard write, even for roles that can't open Links. */
export function showShortLink(
  made: Awaited<ReturnType<typeof shortenAndCopy>>,
  viewLinks: boolean
) {
  const manage = viewLinks ? (
    <ToastAction
      altText="Manage the link"
      onClick={() => openLinkSheet(made.id)}
    >
      Manage
    </ToastAction>
  ) : undefined
  const retry = async () => {
    if (await copyText(made.link)) {
      showShortLink({ ...made, copied: true }, viewLinks)
      return
    }
    toast({
      title: 'Select the link to copy it',
      description: (
        <span className="select-all [overflow-wrap:anywhere]">{made.link}</span>
      ),
      duration: 30000,
      action: manage,
    })
  }
  toast({
    title: made.copied ? 'Short link copied' : 'Short link made',
    description: (
      <span className="select-all [overflow-wrap:anywhere]">
        {made.copied ? made.link.replace(/^https?:\/\//, '') : made.link}
      </span>
    ),
    duration: made.copied ? undefined : 30000,
    action: made.copied ? (
      manage
    ) : (
      <ToastAction altText="Copy the short link" onClick={() => void retry()}>
        Copy
      </ToastAction>
    ),
  })
}
