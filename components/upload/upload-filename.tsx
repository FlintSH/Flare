const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

/** Let CSS shorten the stem first, keeping the version and extension together. */
export function UploadFilename({ name }: { name: string }) {
  const parts = Array.from(graphemes.segment(name), ({ segment }) => segment)
  const split = Math.max(Math.ceil(parts.length / 2), parts.length - 12)
  return (
    <span className="flex min-w-0" dir="ltr">
      <span className="sr-only">{name}</span>
      <span aria-hidden="true" className="truncate">
        {parts.slice(0, split).join('')}
      </span>
      <span
        aria-hidden="true"
        className="max-w-[72%] shrink-0 overflow-hidden whitespace-nowrap text-left [direction:rtl]"
      >
        <bdi dir="ltr">{parts.slice(split).join('')}</bdi>
      </span>
    </span>
  )
}
