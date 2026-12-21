import { shouldRunPageMiddleware } from '@/server/middleware'
import { describe, expect, it } from 'vitest'

const apiPaths = [
  '/api/files',
  '/api/files/chunks',
  '/api/files/chunks/abc123/part/1',
  '/api/settings',
  '/api/auth/session',
]

describe('Hono page middleware matcher', () => {
  it('never runs for API routes, so handlers own auth and receive full request bodies', () => {
    for (const path of apiPaths)
      expect(shouldRunPageMiddleware(path), path).toBe(false)
  })

  it('skips internal bootstrap, favicon, and static assets', () => {
    for (const path of [
      '/_flare/data',
      '/favicon.ico',
      '/assets/main-abc123.js',
      '/fonts/inter/Inter-latin.woff2',
      '/logos/custom.png',
      '/icon.svg',
      '/video-poster.png',
    ])
      expect(shouldRunPageMiddleware(path), path).toBe(false)
  })

  it('still runs for pages, share links, raw content, and short links', () => {
    for (const path of [
      '/',
      '/dashboard',
      '/dashboard/settings',
      '/auth/login',
      '/abc12/report.pdf',
      '/abc12/report.pdf/raw',
      '/u/abc123',
      '/apis-are-not-api/file.png',
    ])
      expect(shouldRunPageMiddleware(path), path).toBe(true)
  })
})
