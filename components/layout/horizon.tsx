import { useId } from 'react'

import { cn } from '@/lib/utils'

/** A small engraving in the instance's ink. Keep it out of the reading order. */
export function Horizon({
  className,
  centered = false,
}: {
  className?: string
  centered?: boolean
}) {
  // A page and its open dialogs can have separate illustrations.
  const id = useId()
  return (
    <svg
      aria-hidden="true"
      className={cn(
        'flare-horizon pointer-events-none text-primary',
        className
      )}
      viewBox={centered ? '188 0 452 112' : '0 0 640 112'}
      fill="none"
    >
      <defs>
        <linearGradient id={id + 'sun'} x2="0" y2="1">
          <stop stopColor="var(--sunlight)" />
          <stop offset=".58" stopColor="var(--sunset)" />
        </linearGradient>
        <radialGradient id={id + 'sky'}>
          <stop stopColor="currentColor" stopOpacity=".22" />
          <stop offset="1" stopColor="currentColor" stopOpacity="0" />
        </radialGradient>
        <path
          id={id + 'star'}
          d="M0 -8Q.5 -.5 6 0Q.5 .5 0 8Q-.5 .5 -6 0Q-.5 -.5 0 -8"
        />
        <path
          id={id + 'ridge'}
          d="M0 78C90 106 151 43 244 69S355 103 436 78S536 41 640 76"
        />
        <path
          id={id + 'dune'}
          d="M0 62C128 37 157 118 285 87S413 57 503 86S592 95 640 85"
        />
        <path id={id + 'front'} d="M0 98Q82 68 191 96T397 94T640 101" />
      </defs>
      <ellipse cx="414" cy="80" rx="162" ry="80" fill={`url(#${id}sky)`} />
      <g stroke="currentColor" strokeWidth=".8">
        <circle cx="414" cy="68" r="52" opacity=".46" />
        <circle cx="414" cy="68" r="62" opacity=".56" strokeDasharray="1 4" />
        <path d="M238 88Q435 -35 604 71" strokeDasharray="4 5" opacity=".42" />
      </g>
      <circle cx="414" cy="68" r="42" fill={`url(#${id}sun)`} />
      <g fill="currentColor">
        <use href={`#${id}star`} x="334" y="24" />
        <use href={`#${id}star`} x="516" y="35" />
        <use href={`#${id}star`} transform="translate(239 43) scale(.64)" />
        <circle cx="286" cy="28" r="1.3" />
        <circle cx="493" cy="25" r="1.6" />
        <circle cx="590" cy="43" r="1.2" />
        <circle cx="164" cy="47" r="1" />
      </g>
      {(['ridge', 'dune', 'front'] as const).map((layer, i) => (
        <g key={layer}>
          <use
            href={`#${id}${layer}`}
            stroke="hsl(var(--background))"
            strokeWidth="96"
            transform="translate(0 50)"
          />
          <g
            stroke="currentColor"
            strokeWidth="1"
            opacity={[0.5, 0.76, 0.9][i]}
          >
            {Array.from({ length: 10 }, (_, line) => (
              <use
                key={line}
                href={`#${id}${layer}`}
                y={line * 4}
                opacity={1 - line * 0.085}
              />
            ))}
          </g>
        </g>
      ))}
    </svg>
  )
}
