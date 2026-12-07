import { describe, expect, it } from 'vitest'

import {
  accessDigest,
  buttonWord,
  changedWords,
} from '@/lib/plugins/confirmations'

describe('the question an action asks', () => {
  it('names its button after the title’s first word, never a second Cancel', () => {
    expect(buttonWord('Post to Discord')).toBe('Post')
    expect(buttonWord('Share')).toBe('Share')
    expect(buttonWord('Cancel my subscription')).toBe('Send')
    expect(buttonWord('cancel it')).toBe('Send')
  })

  it('says what changed about the file', () => {
    const was = { visibility: 'public', hasPassword: false } as const
    expect(
      changedWords(was, { visibility: 'private', hasPassword: false }, 'a.png')
    ).toBe('a.png is now private.')
    expect(
      changedWords(was, { visibility: 'public', hasPassword: true }, 'a.png')
    ).toBe('a.png now has a password.')
    expect(
      changedWords(
        { visibility: 'public', hasPassword: true },
        { visibility: 'public', hasPassword: false },
        'a.png'
      )
    ).toBe('a.png no longer has a password.')
    expect(changedWords(was, was, 'a.png')).toBe('a.png changed.')
  })

  it('digests who can open a file: visibility, password and expiry', () => {
    const file = {
      id: 'f1',
      visibility: 'PUBLIC',
      password: null,
      uploadOptions: { expiresAt: null, folderId: 'x' },
    }
    const digest = accessDigest(file)
    expect(accessDigest({ ...file, uploadOptions: null })).toBe(digest)
    for (const changed of [
      { visibility: 'PRIVATE' },
      { password: 'hash' },
      { uploadOptions: { expiresAt: '2027-01-01T00:00:00.000Z' } },
      { uploadOptions: { expiryAction: 'DELETE' } },
      { id: 'f2' },
    ])
      expect(accessDigest({ ...file, ...changed })).not.toBe(digest)
  })
})
