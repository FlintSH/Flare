import { evaluatePageMiddleware } from '@/server/middleware'
import { beforeAll, describe, expect, it } from 'vitest'

import { isFileUrlPath } from '@/lib/middleware/constants'

beforeAll(() => {
  process.env.NEXTAUTH_SECRET ??= 'file-path-test-secret-0123456789abcdef'
})

// Page middleware answers a signed-out request itself, or lets it reach Flare.
const evaluate = (path: string, userAgent = 'Mozilla/5.0 Firefox/131.0') =>
  evaluatePageMiddleware(
    new Request(new URL(path, 'http://localhost:3000'), {
      headers: { 'user-agent': userAgent },
    })
  )

describe('public file paths', () => {
  it('accepts a share path and its routes when the URL name has no extension', () => {
    for (const path of [
      '/abc12/readme',
      '/abc12/readme/raw',
      '/abc12/readme/direct',
      '/abc12/readme/media',
      '/abc12/readme/embed',
      '/my-vanity/backup-verylongextension1',
      '/abc12/notes-2026-10-25-final/raw',
      // Dot-file names that earlier builds gave names like 日本語.png.
      '/abc12/.png',
    ])
      expect(isFileUrlPath(path), path).toBe(true)
  })

  it('keeps every path with an extension exactly as before', () => {
    for (const path of [
      '/abc12/report.pdf',
      '/abc12/report.pdf/raw',
      '/abc12/clip.mp4/direct',
      '/abc12/clip.mp4/media',
      '/abc12/report.pdf/embed',
      '/avatars/abc12.png',
    ])
      expect(isFileUrlPath(path), path).toBe(true)
  })

  it("never treats Flare's own routes as file paths", () => {
    for (const path of [
      '/dashboard/files',
      '/Dashboard/files',
      '/dashboard/raw',
      '/dashboard/files/raw',
      '/dashboard/files/embed',
      '/dashboard/media',
      '/auth/whatever',
      '/setup/email',
      '/api/files',
      '/admin/users',
      '/avatars/abc12',
      '/ab/readme',
      '/abc12',
      '/abc12/readme/other',
      '/abc12/readme/raw/extra',
      '/-abc/readme',
    ])
      expect(isFileUrlPath(path), path).toBe(false)
  })
})

describe('signed-out middleware handling', () => {
  it('lets signed-out visitors open public files without an extension', async () => {
    for (const path of [
      '/abc12/readme',
      '/abc12/readme/raw',
      '/abc12/readme/direct',
      '/abc12/readme/media',
      '/abc12/readme/embed',
      '/abc12/report.pdf',
    ])
      expect(await evaluate(path), path).toBeNull()
  })

  it('still sends signed-out visitors from app pages to sign in', async () => {
    for (const path of ['/dashboard/files', '/dashboard/settings']) {
      const response = await evaluate(path)
      expect(response?.status, path).toBe(307)
      // Relative: the browser keeps its own scheme and host.
      expect(response?.headers.get('location')).toBe('/auth/login')
    }
  })

  it('lets an MCP client read the sign-in metadata before anyone has signed in', async () => {
    for (const path of [
      '/.well-known/oauth-protected-resource',
      '/.well-known/oauth-protected-resource/api/mcp',
      '/.well-known/oauth-authorization-server',
    ]) {
      expect(isFileUrlPath(path), path).toBe(false)
      // A client is no browser, and names itself however it likes.
      for (const agent of [
        'claude-code/2.1',
        'node',
        'Mozilla/5.0 Firefox/131.0',
      ])
        expect(await evaluate(path, agent), `${path} as ${agent}`).toBeNull()
    }
  })

  it('sends a signed-out visitor from the consent screen to sign in', async () => {
    const response = await evaluate('/auth/connect?request=blob')
    expect(response?.status).toBe(307)
    expect(response?.headers.get('location')).toBe('/auth/login')
  })

  it('never sends a request for a static file to sign in, even a missing one', async () => {
    for (const path of [
      '/favicon.ico',
      '/assets/main-abc123.js',
      '/fonts/inter/OFL.txt',
      '/logos/custom.png',
      '/icon.svg',
      '/video-poster.png',
    ])
      expect(await evaluate(path), path).toBeNull()
  })
})
