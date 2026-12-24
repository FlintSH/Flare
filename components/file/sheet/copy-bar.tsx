import { type ReactNode, useEffect, useRef, useState } from 'react'

import { Check, Copy } from 'lucide-react'

import { copyAndSay } from '@/components/shared/copy-and-say'
import { Button } from '@/components/ui/button'

/** A link with Copy beside it. */
export function CopyBar({
  link,
  text = link,
  children,
}: {
  link: string
  /** What Copy gives, when it isn't the bare link. */
  text?: string
  children?: ReactNode
}) {
  // Another format hasn't been copied yet, so its button says Copy.
  const [copied, setCopied] = useState<string>()
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])
  const copy = async () => {
    if (
      !(await copyAndSay(text, {
        done: 'Link copied',
        failed: 'Couldn’t copy the link',
        hint: 'Select the link and copy it manually.',
      }))
    )
      return
    setCopied(text)
    // Each copy shows Copied for its own two seconds.
    clearTimeout(timer.current)
    timer.current = setTimeout(() => setCopied(undefined), 2000)
  }
  const { host, origin } = new URL(link)
  return (
    <div className="flex items-center gap-2 px-5 py-4">
      <code
        className="min-w-0 flex-1 truncate rounded-lg border border-border/60 bg-background/60 px-3 py-2 font-mono text-xs text-muted-foreground"
        title={link}
      >
        {/* On a phone the path, which tells links apart, gets the room. */}
        <span className="max-sm:hidden">{host}</span>
        {link.slice(origin.length)}
      </code>
      <Button size="sm" className="h-9" onClick={() => void copy()}>
        {copied === text ? (
          <Check className="h-4 w-4" />
        ) : (
          <Copy className="h-4 w-4" />
        )}
        {copied === text ? 'Copied' : 'Copy'}
      </Button>
      {children}
    </div>
  )
}
