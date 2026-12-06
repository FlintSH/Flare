import { Fragment } from 'react'

import { linkify, paragraphs } from '@/lib/instance-pages'

/** An instance page's plain text, with its addresses as links. */
export function InstancePageText({ text }: { text: string }) {
  return (
    <div className="space-y-4 text-pretty text-[15px] leading-relaxed [overflow-wrap:anywhere]">
      {/* The text is fixed for the page's life, so a position is a stable key. */}
      {paragraphs(text).map((lines, index) => (
        // react-doctor-disable-next-line react-doctor/no-array-index-as-key -- fixed text, never reordered
        <p key={index}>
          {lines.map((line, at) => (
            <Fragment key={at}>
              {at > 0 && <br />}
              {linkify(line).map((part, partAt) =>
                part.kind === 'link' ? (
                  <a
                    key={partAt}
                    href={part.href}
                    rel="noopener noreferrer nofollow"
                    className="font-medium text-foreground underline underline-offset-4 hover:text-primary"
                  >
                    {part.text}
                  </a>
                ) : (
                  <Fragment key={partAt}>{part.text}</Fragment>
                )
              )}
            </Fragment>
          ))}
        </p>
      ))}
    </div>
  )
}
