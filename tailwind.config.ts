import type { Config } from 'tailwindcss'
import animate from 'tailwindcss-animate'

export default {
  darkMode: ['class'],
  // Hover styles only where a pointer can hover, so a tap on a phone
  // doesn't leave a control looking hovered.
  future: { hoverOnlyWhenSupported: true },
  content: [
    './client/**/*.{js,ts,jsx,tsx}',
    './server/**/*.{js,ts,jsx,tsx}',
    './components/**/*.{js,ts,jsx,tsx,mdx}',
    './app/**/*.{js,ts,jsx,tsx,mdx}',
  ],
  theme: {
    extend: {
      fontFamily: {
        sans: ['var(--font-inter)'],
      },
      colors: {
        background: 'hsl(var(--background))',
        foreground: 'hsl(var(--foreground))',
        card: {
          DEFAULT: 'hsl(var(--card))',
          foreground: 'hsl(var(--card-foreground))',
        },
        popover: {
          DEFAULT: 'hsl(var(--popover))',
          foreground: 'hsl(var(--popover-foreground))',
        },
        primary: {
          DEFAULT: 'hsl(var(--primary))',
          foreground: 'hsl(var(--primary-foreground))',
        },
        secondary: {
          DEFAULT: 'hsl(var(--secondary))',
          foreground: 'hsl(var(--secondary-foreground))',
        },
        muted: {
          DEFAULT: 'hsl(var(--muted))',
          foreground: 'hsl(var(--muted-foreground))',
        },
        accent: {
          DEFAULT: 'hsl(var(--accent))',
          foreground: 'hsl(var(--accent-foreground))',
        },
        destructive: {
          DEFAULT: 'hsl(var(--destructive))',
          foreground: 'hsl(var(--destructive-foreground))',
          // Filled destructive buttons (lifted in dark mode; app/globals.css).
          fill: 'var(--destructive-fill)',
        },
        border: 'hsl(var(--border))',
        input: 'hsl(var(--input))',
        ring: 'hsl(var(--ring))',
        control: 'var(--control)',
        overlay: 'var(--overlay)',
        panel: 'var(--panel)',
        scrim: 'var(--scrim)',
        success: 'hsl(var(--success))',
        warning: 'hsl(var(--warning))',
        danger: 'hsl(var(--danger))',
        info: 'hsl(var(--info))',
        chart: {
          '1': 'hsl(var(--chart-1))',
          '2': 'hsl(var(--chart-2))',
          '3': 'hsl(var(--chart-3))',
          '4': 'hsl(var(--chart-4))',
          '5': 'hsl(var(--chart-5))',
        },
      },
      // Destructive text keeps the destructive hue at a readable lightness
      // (see app/globals.css); fills and borders use the palette colour.
      textColor: {
        destructive: { DEFAULT: 'var(--destructive-text)' },
      },
      borderRadius: {
        lg: 'var(--radius)',
        md: 'calc(var(--radius) - 2px)',
        sm: 'calc(var(--radius) - 4px)',
      },
      backgroundImage: {
        'gradient-radial': 'radial-gradient(var(--tw-gradient-stops))',
        'radial-gradient':
          'radial-gradient(circle at center, var(--tw-gradient-stops))',
        // Moving stripes on a progress bar while work runs.
        stripes:
          'linear-gradient(-45deg, rgb(255 255 255 / 0.22) 25%, transparent 25%, transparent 50%, rgb(255 255 255 / 0.22) 50%, rgb(255 255 255 / 0.22) 75%, transparent 75%)',
      },
      // Search indexing in Settings: a line sweeping over the picture being
      // read, and stripes moving along a bar that is filling.
      keyframes: {
        // Loading states fade in only after a moment, so an answer that
        // comes quickly never flashes one.
        reveal: {
          from: { opacity: '0' },
          to: { opacity: '1' },
        },
        scan: {
          from: { transform: 'translateY(-100%)' },
          to: { transform: 'translateY(100%)' },
        },
        stripes: {
          from: { backgroundPosition: '0 0' },
          to: { backgroundPosition: '1rem 0' },
        },
      },
      animation: {
        reveal: 'reveal 200ms ease-out 250ms both',
        scan: 'scan 1.8s cubic-bezier(0.45, 0, 0.55, 1) infinite',
        stripes: 'stripes 0.9s linear infinite',
      },
    },
  },
  plugins: [animate],
} satisfies Config
