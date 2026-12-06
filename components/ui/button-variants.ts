import { cva } from 'class-variance-authority'

export const buttonVariants = cva(
  'inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-md text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:pointer-events-none disabled:text-muted-foreground disabled:opacity-50 disabled:grayscale [&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0 [&>svg:not(.ml-auto)]:mx-0',
  {
    variants: {
      variant: {
        // Disabled filled buttons become a faint outline with muted text, so
        // they match disabled outline buttons in every palette instead of a
        // grey that follows the accent.
        default:
          'glass-gloss border border-transparent bg-primary text-primary-foreground hover:bg-primary/90 disabled:border-control disabled:bg-transparent disabled:shadow-none',
        destructive:
          'glass-gloss border border-transparent bg-destructive-fill text-destructive-foreground hover:brightness-110 disabled:border-control disabled:bg-transparent disabled:shadow-none',
        // Outline buttons are clear raised glass: they take the tint of the
        // surface they sit on, with a lit top edge.
        outline:
          'glass-raised border border-control dark:border-transparent hover:bg-accent hover:text-accent-foreground',
        secondary:
          'glass-raised bg-secondary/70 text-secondary-foreground hover:bg-secondary',
        ghost: 'hover:bg-accent hover:text-accent-foreground',
        link: 'text-primary underline-offset-4 hover:underline',
      },
      size: {
        default: 'h-9 px-4 py-2',
        sm: 'h-8 rounded-md px-3 text-xs',
        lg: 'h-10 rounded-md px-8',
        icon: 'h-9 w-9',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  }
)
