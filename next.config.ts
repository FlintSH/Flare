import type { NextConfig } from 'next'

const nextConfig: NextConfig = {
  output: 'standalone',
  reactCompiler: true,
  experimental: {
    // A page fetched in full ahead of a click (the bar's links fetch theirs
    // when reached for) is used for 30 seconds, not the default 5 minutes:
    // long enough to cover the click, short enough that its server-drawn
    // settings are never far behind.
    staleTimes: { static: 30 },
  },
  // Flare's CI checks types in a job of its own, so its builds skip the
  // check `next build` would repeat. Everywhere else it still runs.
  typescript: {
    ignoreBuildErrors: process.env.FLARE_SKIP_BUILD_TYPECHECK === '1',
  },
  // Put every page's metadata in its <head>, whoever asks. By default only
  // fetchers Next.js knows by name get that, and the rest find a share
  // page's preview tags streamed into the body, where many never look.
  htmlLimitedBots: /.*/,
  // Uploads and in-progress upload data live here at runtime. Keep them out
  // of route traces, so builds don't copy them into .next/standalone.
  outputFileTracingExcludes: {
    '/*': ['./uploads/**/*', './tmp/**/*'],
  },
  // Reading a plugin strips its types with amaro, whose WebAssembly is
  // embedded in a 3 MB script. Load it from node_modules instead of
  // copying it into every server bundle that reads a plugin.
  serverExternalPackages: ['amaro'],
  // Browsers ask for /favicon.ico on pages that link no icon, such as an
  // image or PDF opened on its own, so answer it with the custom favicon.
  async rewrites() {
    return [{ source: '/favicon.ico', destination: '/api/favicon' }]
  },
  async headers() {
    return [
      {
        source: '/(.*)',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          {
            key: 'Permissions-Policy',
            value: 'camera=(), microphone=(), geolocation=()',
          },
          {
            key: 'Strict-Transport-Security',
            value: 'max-age=63072000; includeSubDomains; preload',
          },
          // Pages opened from other sites, or that open them, get no window
          // reference to each other. Flare's own links already use noopener.
          { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
        ],
      },
      {
        source: '/auth/:path*',
        headers: [
          { key: 'Referrer-Policy', value: 'no-referrer' },
          { key: 'Cache-Control', value: 'no-store' },
        ],
      },
      // The sign-in endpoint answers refusals as pages of its own; no other
      // page, Flare's included, may frame them or the consent screen.
      {
        source: '/api/oauth/authorize/:path*',
        headers: [
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'Referrer-Policy', value: 'no-referrer' },
          { key: 'Cache-Control', value: 'no-store' },
        ],
      },
      {
        source: '/api/oauth/authorize',
        headers: [
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'Referrer-Policy', value: 'no-referrer' },
          { key: 'Cache-Control', value: 'no-store' },
        ],
      },
      // A transfer URL is a short-lived bearer link: it must never travel in
      // a Referer header.
      {
        source: '/api/mcp/transfer/:path*',
        headers: [
          { key: 'Referrer-Policy', value: 'no-referrer' },
          { key: 'Cache-Control', value: 'no-store' },
        ],
      },
      {
        source: '/api/auth/email/:path*',
        headers: [{ key: 'Cache-Control', value: 'no-store' }],
      },
    ]
  },
}

export default nextConfig
