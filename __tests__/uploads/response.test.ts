import { describe, expect, it } from 'vitest'

import { parseUploadResponse } from '@/lib/uploads/response'

describe('upload completion responses', () => {
  it('reads the stored file', () => {
    const file = {
      id: 'cm_file',
      url: 'https://files.example/alice/note.txt',
      pageUrl: 'https://files.example/alice/note.txt',
      name: 'note.txt',
      size: 0,
      type: 'text/plain',
    }
    expect(parseUploadResponse(file)).toEqual(file)
  })

  it.each([null, undefined, [], 'uploaded', {}, { url: 7 }])(
    'rejects an answer that names no file instead of completing the queue: %j',
    (value) => {
      expect(() => parseUploadResponse(value)).toThrow(
        'Could not read the upload response.'
      )
    }
  )
})
