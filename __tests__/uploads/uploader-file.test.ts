import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  UPLOADER_CLIENT_IDS,
  uploaderClients,
} from '@/lib/uploads/uploader-clients'
import {
  uploaderFile,
  uploaderToolOptions,
} from '@/lib/uploads/uploader-clients/server'

vi.mock('@/lib/database/prisma', () => ({ prisma: {} }))

const SECRET = 'flr_made-for-this-tool'
const credential = {
  token: SECRET,
  label: 'Work laptop',
  accountName: 'Alice Example',
}

beforeEach(() => {
  vi.stubEnv('NEXTAUTH_URL', 'https://files.example/')
})
afterEach(() => {
  vi.unstubAllEnvs()
})

describe("a tool's file for a token of its own", () => {
  it.each(UPLOADER_CLIENT_IDS)(
    '%s uploads with the token and names no profile',
    (id) => {
      const file = uploaderFile(id, uploaderToolOptions(id)!, credential)
      const client = uploaderClients[id]
      expect(file.contentType).toBe(client.contentType)
      expect(file.filename).toBe(
        `alice-example-${client.fileName(client.defaults as never)}`
      )
      // The token carries its upload settings itself.
      expect(file.content).toContain('https://files.example/api/files')
      expect(file.content).not.toContain('profileId')
      expect(file.content).toContain(SECRET)
      // Once: the file is the only place the secret is written.
      expect(file.content.split(SECRET)).toHaveLength(2)
    }
  )

  it('writes a ShareX uploader that reads the share link', () => {
    const file = uploaderFile('sharex', {}, credential)
    expect(JSON.parse(file.content)).toMatchObject({
      RequestMethod: 'POST',
      RequestURL: 'https://files.example/api/files',
      Headers: { Authorization: `Bearer ${SECRET}` },
      FileFormName: 'file',
      URL: '{json:data.pageUrl}',
    })
    expect(file.filename).toBe('alice-example-sharex.sxcu')
  })

  it('names an iTake uploader after the connection', () => {
    const file = uploaderFile(
      'itake',
      {},
      {
        ...credential,
        label: 'Mac "studio"',
      }
    )
    expect(JSON.parse(file.content)).toEqual({
      name: 'Flare — Mac "studio"',
      request: {
        url: 'https://files.example/api/files',
        method: 'POST',
        headers: { Authorization: `Bearer ${SECRET}` },
      },
      body: { type: 'multipart', fileField: 'file', fields: {} },
      response: { linkPath: 'data.pageUrl' },
    })
  })

  it.each(['flameshot', 'spectacle', 'bash'] as const)(
    'writes a %s script that holds the token and the address',
    (id) => {
      const { content } = uploaderFile(id, uploaderToolOptions(id)!, credential)
      expect(content.startsWith('#!/bin/bash')).toBe(true)
      expect(content).toContain(`UPLOAD_TOKEN="${SECRET}"`)
      expect(content).toContain('API_URL="https://files.example/api/files"')
    }
  )

  it('follows the switches a tool takes', () => {
    const wayland = uploaderFile(
      'flameshot',
      uploaderToolOptions('flameshot', { useWayland: true })!,
      credential
    )
    expect(wayland.content).toContain('wl-copy')
    const recording = uploaderFile(
      'spectacle',
      uploaderToolOptions('spectacle', { scriptType: 'recording' })!,
      credential
    )
    expect(recording.filename).toBe('alice-example-spectacle-recording.sh')
  })

  it('keeps a base path, and names a file after an account without a name', () => {
    vi.stubEnv('NEXTAUTH_URL', 'https://example.com/flare/')
    const file = uploaderFile('bash', {}, { ...credential, accountName: null })
    expect(file.content).toContain(
      'API_URL="https://example.com/flare/api/files"'
    )
    expect(file.filename).toBe('user-upload.sh')
  })

  it('keeps the filename safe when the account name has header characters', () => {
    const file = uploaderFile(
      'bash',
      {},
      { ...credential, accountName: 'Jane "Mac"\r\nUser' }
    )
    expect(file.filename).toBe('jane--mac---user-upload.sh')
  })

  it.each([
    ['https://flare.test///', 'https://flare.test/api/files'],
    ['http://localhost:3210/', 'http://localhost:3210/api/files'],
    // Development alone falls back to localhost.
    ['', 'http://localhost:3000/api/files'],
  ])('uploads to the server URL %j in development', (baseUrl, expected) => {
    vi.stubEnv('NODE_ENV', 'development')
    vi.stubEnv('NEXTAUTH_URL', baseUrl)
    const file = uploaderFile('sharex', {}, credential)
    expect(JSON.parse(file.content).RequestURL).toBe(expected)
  })

  it.each([
    '',
    'not-a-url',
    'ftp://flare.test',
    'file:///tmp/flare',
    'https://username:password@flare.test',
    'https://flare.test?unexpected=query',
    'https://flare.test#fragment',
  ])('writes no file for the server URL %j in production', (baseUrl) => {
    vi.stubEnv('NODE_ENV', 'production')
    vi.stubEnv('NEXTAUTH_URL', baseUrl)
    expect(() => uploaderFile('bash', {}, credential)).toThrow(
      'Invalid server URL configuration'
    )
  })
})

describe("a tool's switches", () => {
  it('fills in the defaults for the ones left out', () => {
    expect(uploaderToolOptions('sharex')).toEqual({})
    expect(uploaderToolOptions('flameshot')).toEqual({
      useWayland: false,
      useCompositor: false,
    })
    expect(uploaderToolOptions('flameshot', { useCompositor: true })).toEqual({
      useWayland: false,
      useCompositor: true,
    })
    expect(
      uploaderToolOptions('spectacle', {
        captureMode: 'fullscreen',
        delay: 500,
      })
    ).toEqual({
      scriptType: 'screenshot',
      useWayland: false,
      includePointer: false,
      captureMode: 'fullscreen',
      recordingMode: 'region',
      delay: 500,
    })
  })

  it('is null for a value the tool does not take', () => {
    expect(uploaderToolOptions('flameshot', { useWayland: 'yes' })).toBeNull()
    expect(
      uploaderToolOptions('spectacle', { captureMode: '$(reboot)' })
    ).toBeNull()
    expect(uploaderToolOptions('spectacle', { delay: 10_001 })).toBeNull()
  })

  it('drops what the tool has no switch for', () => {
    expect(uploaderToolOptions('bash', { useWayland: true })).toEqual({})
  })
})
