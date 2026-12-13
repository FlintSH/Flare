import { cva } from 'class-variance-authority'

export const buttonVariants = cva(
  'inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-sm text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:pointer-events-none disabled:text-muted-foreground disabled:opacity-50 disabled:grayscale [&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0 [&>svg:not(.ml-auto)]:mx-0',
  {
    variants: {
      variant: {
        // Disabled filled buttons become a faint outline with muted text, so
        // they match disabled outline buttons in every palette instead of a
        // grey that follows the accent.
        default:
          'flare-action border border-transparent bg-primary font-semibold text-primary-foreground hover:brightness-105 disabled:border-control disabled:bg-transparent disabled:shadow-none',
        destructive:
          'border border-transparent bg-destructive-fill text-destructive-foreground shadow-sm hover:brightness-110 disabled:border-control disabled:bg-transparent disabled:shadow-none',
        // Outline buttons take the surface they sit on, so they don't read as
        // recessed slots on lifted dialogs.
        outline:
          'border border-control bg-transparent shadow-sm hover:bg-accent hover:text-accent-foreground',
        secondary:
          'bg-secondary text-secondary-foreground shadow-sm hover:bg-secondary/80',
        ghost: 'hover:bg-accent hover:text-accent-foreground',
        link: 'text-primary underline-offset-4 hover:underline',
      },
      size: {
        default: 'h-9 px-4 py-2',
        sm: 'h-8 rounded-sm px-3 text-xs',
        lg: 'h-10 rounded-sm px-8',
        icon: 'h-9 w-9',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  }
)
