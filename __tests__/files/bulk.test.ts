import { afterEach, describe, expect, it, vi } from 'vitest'

import { RefusedRequest } from '@/lib/client/request'
import {
  eachFile,
  failureReport,
  sharedAccess,
  sharedExpiry,
} from '@/lib/files/bulk'

const named = (...names: string[]) => names.map((name) => ({ name }))
const live = () => new AbortController().signal

afterEach(() => {
  vi.restoreAllMocks()
})

describe('eachFile', () => {
  it('changes every file and answers in the files’ order', async () => {
    const seen: string[] = []
    const progress: number[] = []
    const outcomes = await eachFile(
      named('a', 'b', 'c', 'd', 'e', 'f'),
      async (file) => {
        // Later files answer first.
        await new Promise((resolve) =>
          setTimeout(resolve, 'fedcba'.indexOf(file.name))
        )
        seen.push(file.name)
      },
      { signal: live(), onProgress: (done) => progress.push(done) }
    )
    expect(seen.toSorted()).toEqual(['a', 'b', 'c', 'd', 'e', 'f'])
    expect(outcomes.map((outcome) => outcome.file.name)).toEqual([
      'a',
      'b',
      'c',
      'd',
      'e',
      'f',
    ])
    expect(outcomes.every((outcome) => !outcome.error)).toBe(true)
    expect(progress).toEqual([1, 2, 3, 4, 5, 6])
  })

  it('runs a few at a time', async () => {
    let running = 0
    let most = 0
    await eachFile(
      named(...'abcdefghij'),
      async () => {
        most = Math.max(most, ++running)
        await new Promise((resolve) => setTimeout(resolve, 2))
        running--
      },
      { signal: live() }
    )
    expect(most).toBe(4)
  })

  it('keeps going past a file that fails, with a reason for each', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    const offline = new TypeError('Failed to fetch')
    const broken = new Error('Unexpected token < in JSON')
    const outcomes = await eachFile(
      named('kept', 'gone', 'offline', 'refused', 'broken'),
      async (file) => {
        if (file.name === 'gone')
          throw new RefusedRequest('File not found', 404)
        if (file.name === 'offline') throw offline
        if (file.name === 'refused')
          throw new RefusedRequest('Permission denied', 403)
        if (file.name === 'broken') throw broken
      },
      { signal: live() }
    )
    expect(outcomes).toEqual([
      { file: { name: 'kept' } },
      { file: { name: 'gone' }, error: 'File not found', gone: true },
      // No answer arrived: the reason, not the browser's words for it.
      { file: { name: 'offline' }, error: 'Check your connection.' },
      { file: { name: 'refused' }, error: 'Permission denied' },
      { file: { name: 'broken' }, error: 'Please try again.' },
    ])
    // A refusal is the server's answer; anything else is logged.
    expect(logged.mock.calls).toEqual([
      ['Error changing a file:', offline],
      ['Error changing a file:', broken],
    ])
  })

  it('logs nothing for a request the page gave up on', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    const controller = new AbortController()
    await eachFile(
      named('a'),
      async () => {
        controller.abort()
        throw new DOMException('The operation was aborted.', 'AbortError')
      },
      { signal: controller.signal }
    )
    expect(logged).not.toHaveBeenCalled()
  })

  it('stops starting files once the page that asked is gone', async () => {
    const controller = new AbortController()
    const started: string[] = []
    const outcomes = await eachFile(
      named(...'abcdefgh'),
      async (file) => {
        started.push(file.name)
        await Promise.resolve()
        controller.abort()
      },
      { signal: controller.signal }
    )
    // The four already in flight finish; the rest are never asked.
    expect(started).toEqual(['a', 'b', 'c', 'd'])
    expect(outcomes.map((outcome) => outcome.file.name)).toEqual([
      'a',
      'b',
      'c',
      'd',
    ])
  })
})

describe('failureReport', () => {
  it('says nothing when every file changed', () => {
    expect(failureReport([{ file: { name: 'a' } }])).toBeNull()
    expect(failureReport([])).toBeNull()
  })

  it('names one file that didn’t change, and how many did', () => {
    expect(
      failureReport([
        { file: { name: 'a.png' } },
        { file: { name: 'notes.txt' }, error: 'File not found', gone: true },
        { file: { name: 'b.png' } },
      ])
    ).toBe('Changed 2 of 3. notes.txt couldn’t be changed: File not found')
  })

  it('names the first few of several, with each reason once', () => {
    expect(
      failureReport([
        { file: { name: 'a' }, error: 'File not found' },
        { file: { name: 'b' }, error: 'File not found' },
        { file: { name: 'c' }, error: 'Please try again.' },
        { file: { name: 'd' }, error: 'File not found' },
        { file: { name: 'e' }, error: 'File not found' },
      ])
    ).toBe(
      '5 files couldn’t be changed (a, b, c and 2 more): File not found Please try again.'
    )
  })
})

describe('sharedAccess', () => {
  it('answers for files that agree', () => {
    expect(
      sharedAccess([{ visibility: 'PRIVATE' }, { visibility: 'PRIVATE' }])
    ).toEqual({ value: 'PRIVATE', public: 0, private: 2 })
    expect(sharedAccess([{ visibility: 'PUBLIC' }])).toEqual({
      value: 'PUBLIC',
      public: 1,
      private: 0,
    })
  })

  it('has no one answer for files that differ, and counts each', () => {
    expect(
      sharedAccess([
        { visibility: 'PUBLIC' },
        { visibility: 'PRIVATE' },
        { visibility: 'PUBLIC' },
      ])
    ).toEqual({ value: null, public: 2, private: 1 })
    expect(sharedAccess([]).value).toBeNull()
  })
})

describe('sharedExpiry', () => {
  const at = '2027-01-31T18:00:00.000Z'

  it('has nothing pending when no file expires', () => {
    expect(sharedExpiry([{}, { expiresAt: null }])).toEqual({
      expires: null,
      outcome: 'DELETE',
      pending: 0,
    })
  })

  it('answers with the deadline and outcome every file shares', () => {
    expect(
      sharedExpiry([
        { expiresAt: at, expiryAction: 'SET_PRIVATE' },
        // The same instant, written with an offset.
        {
          expiresAt: '2027-01-31T19:00:00.000+01:00',
          expiryAction: 'SET_PRIVATE',
        },
      ])
    ).toEqual({ expires: new Date(at), outcome: 'SET_PRIVATE', pending: 2 })
    // A deadline without a recorded outcome deletes.
    expect(sharedExpiry([{ expiresAt: at }])).toEqual({
      expires: new Date(at),
      outcome: 'DELETE',
      pending: 1,
    })
  })

  it('has no one deadline when only some files expire', () => {
    expect(
      sharedExpiry([{ expiresAt: at, expiryAction: 'SET_PRIVATE' }, {}])
    ).toEqual({ expires: null, outcome: 'SET_PRIVATE', pending: 1 })
  })

  it('has no one deadline when the times or the outcomes differ', () => {
    expect(
      sharedExpiry([
        { expiresAt: at, expiryAction: 'DELETE' },
        { expiresAt: '2027-02-01T18:00:00.000Z', expiryAction: 'DELETE' },
      ])
    ).toEqual({ expires: null, outcome: 'DELETE', pending: 2 })
    expect(
      sharedExpiry([
        { expiresAt: at, expiryAction: 'DELETE' },
        { expiresAt: at, expiryAction: 'SET_PRIVATE' },
      ])
    ).toEqual({ expires: null, outcome: 'DELETE', pending: 2 })
  })
})
