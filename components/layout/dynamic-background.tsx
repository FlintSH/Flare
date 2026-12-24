import { useAppearance } from '@/components/providers/appearance-context'

export function DynamicBackground() {
  const { theme } = useAppearance()
  if (theme.enabled && theme.background === 'plain')
    return <div className="fixed inset-0 -z-10 bg-background" />
  if (theme.enabled && theme.background === 'grid')
    return (
      <div
        className="fixed inset-0 -z-10 bg-background"
        style={{
          backgroundImage:
            'linear-gradient(hsl(var(--border) / .4) 1px, transparent 1px), linear-gradient(90deg, hsl(var(--border) / .4) 1px, transparent 1px)',
          backgroundSize: '48px 48px',
        }}
      />
    )
  // The default dark primary is near white: at full strength its glow hazes
  // the page until it matches the panels, so dark mode keeps only a hint.
  return (
    <div className="fixed inset-0 -z-10">
      <div className="absolute inset-0 bg-gradient-to-br from-background via-background to-background/95" />
      <div className="absolute inset-0 bg-gradient-to-tr from-primary/[.08] via-transparent to-transparent dark:from-primary/[.02]" />
      <div className="absolute inset-0 bg-gradient-to-bl from-transparent via-transparent to-secondary/[.06]" />
      <div className="absolute inset-0 bg-gradient-to-r from-transparent via-accent/[.04] to-transparent" />
      <div className="absolute inset-0 bg-radial-gradient from-primary/[.025] via-transparent to-background/50" />
      <div
        className="absolute inset-0 opacity-[0.015] mix-blend-overlay"
        style={{
          backgroundImage: `url("data:image/svg+xml,%3Csvg viewBox='0 0 256 256' xmlns='http://www.w3.org/2000/svg'%3E%3Cfilter id='noiseFilter'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.9' numOctaves='4' stitchTiles='stitch'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23noiseFilter)'/%3E%3C/svg%3E")`,
        }}
      />
    </div>
  )
}
