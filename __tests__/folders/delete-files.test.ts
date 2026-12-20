import { describe, expect, it } from 'vitest'

import { confirmedFileCount } from '@/lib/library/delete-files'

const user = { credential: 'session' as const, permissions: ['files.delete'] }
const request = (query: string) =>
  new Request('http://localhost/api/folders/id' + query, { method: 'DELETE' })

describe('file deletion confirmation', () => {
  it('keeps files by default', () => {
    expect(confirmedFileCount(request(''), user)).toBeUndefined()
  })
  it.each(['true', '0', '-1', '1.2', '2&deleteFiles=3', ''])(
    'rejects invalid counts (%s)',
    (value) => {
      expect(() =>
        confirmedFileCount(request('?deleteFiles=' + value), user)
      ).toThrow(expect.objectContaining({ status: 400 }))
    }
  )
  it('requires both a session and file deletion permission', () => {
    const req = request('?deleteFiles=2')
    expect(() =>
      confirmedFileCount(req, { ...user, permissions: ['folders.manage'] })
    ).toThrow(expect.objectContaining({ status: 403 }))
    expect(() =>
      confirmedFileCount(req, { ...user, credential: 'upload-token' })
    ).toThrow(expect.objectContaining({ status: 403 }))
  })
})
