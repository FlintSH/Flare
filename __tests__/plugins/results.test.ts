import { describe, expect, it } from 'vitest'

import type { PluginPermission } from '@/lib/plugins/manifest'
import { PLUGIN_PERMISSIONS } from '@/lib/plugins/manifest'
import { PERMISSION_WORDS, powers } from '@/lib/plugins/policy'
import {
  combineChanges,
  describeChangedFields,
  judgeCase,
  readUploadResult,
} from '@/lib/plugins/results'

const upload = {
  name: 'Screenshot 1.png',
  type: 'image/png',
  size: 10,
  folder: null,
  visibility: 'public' as const,
  hasPassword: false,
}
const all = [...PLUGIN_PERMISSIONS]
const read = (value: unknown, permissions: PluginPermission[] = all) =>
  readUploadResult(value, upload, permissions)

describe('what an upload check returns', () => {
  it('reads changes the plugin was granted', () => {
    expect(
      read({
        folder: ' Screenshots ',
        tags: ['shot', 'SHOT', 'png'],
        name: 'Shot.png',
      })
    ).toEqual({
      ok: true,
      outcome: {
        changes: {
          folder: 'Screenshots',
          tags: ['shot', 'png'],
          name: 'Shot.png',
        },
      },
    })
    expect(read(undefined)).toEqual({ ok: true, outcome: { changes: {} } })
  })

  it('fails a field the plugin was not granted, naming the permission', () => {
    expect(read({ refuse: 'no' }, ['files:organize'])).toEqual({
      ok: false,
      message:
        'refuse needs the uploads:refuse permission. Add it to permissions.',
    })
    expect(read({ folder: 'x' }, ['uploads:refuse'])).toMatchObject({
      ok: false,
    })
    expect(read({ visibility: 'private' }, ['files:organize'])).toMatchObject({
      ok: false,
      message: expect.stringContaining('files:share'),
    })
    expect(
      read({ expires: { after: '30d', then: 'delete' } }, ['files:organize'])
    ).toMatchObject({
      ok: false,
      message: expect.stringContaining('files:delete'),
    })
  })

  it('never makes a file less private and keeps the extension', () => {
    expect(read({ visibility: 'public' })).toEqual({
      ok: false,
      message: 'Plugins can only make files more private',
    })
    expect(read({ name: 'Shot.exe' })).toMatchObject({
      ok: false,
      message: 'name must keep the extension .png',
    })
    expect(read({ name: 'a/b.png' })).toMatchObject({ ok: false })
  })

  it('reads refusals and refuses unknown fields', () => {
    expect(read({ refuse: true })).toEqual({
      ok: true,
      outcome: { changes: {}, refuse: true },
    })
    expect(read({ refuse: 'x'.repeat(400) })).toMatchObject({
      ok: true,
      outcome: { refuse: 'x'.repeat(300) },
    })
    expect(read({ password: 'hunter2' })).toEqual({
      ok: false,
      message: 'onUpload returned an unknown field, password',
    })
    expect(read('folder')).toMatchObject({ ok: false })
  })

  it('accepts expiry durations up to a year', () => {
    expect(read({ expires: { after: '2w', then: 'private' } })).toMatchObject({
      ok: true,
    })
    expect(read({ expires: { after: '400d', then: 'delete' } })).toMatchObject({
      ok: false,
    })
    expect(read({ expires: { after: '1 day', then: 'delete' } })).toMatchObject(
      { ok: false }
    )
  })

  it('combines several checks: later names and folders win, tags add up', () => {
    expect(
      combineChanges(
        { folder: 'A', tags: ['x'] },
        { folder: 'B', tags: ['X', 'y'], name: 'n.png' }
      )
    ).toEqual({ folder: 'B', tags: ['x', 'y'], name: 'n.png' })
  })

  it('words changes for everyone without the values', () => {
    expect(describeChangedFields(['folder', 'tags'])).toBe('Moved and tagged')
    expect(describeChangedFields([])).toBe('No change')
  })
})

describe('judging a test case', () => {
  const test = {
    upload: { name: 'setup.exe', type: 'application/x-msdownload' },
    expect: { refuse: 'No programs' },
  }
  it('passes a matching refusal and explains a mismatch', () => {
    expect(
      judgeCase(test, {
        status: 'ok',
        outcome: { changes: {}, refuse: 'No programs' },
        logs: [],
      })
    ).toMatchObject({ pass: true, got: 'Refused: No programs' })
    expect(
      judgeCase(test, { status: 'ok', outcome: { changes: {} }, logs: [] })
    ).toMatchObject({
      pass: false,
      detail: 'Expected a refusal',
      got: 'No change',
    })
    expect(
      judgeCase(test, { status: 'error', message: 'boom', line: 3, logs: [] })
    ).toMatchObject({ pass: false, got: 'Failed: boom (line 3)' })
  })

  it('compares tags without regard to order or case', () => {
    expect(
      judgeCase(
        { upload: test.upload, expect: { changes: { tags: ['a', 'B'] } } },
        { status: 'ok', outcome: { changes: { tags: ['b', 'a'] } }, logs: [] }
      ).pass
    ).toBe(true)
  })
})

describe('review words', () => {
  it('words every permission, and nothing more than what was granted', () => {
    const none = powers(['onUpload'], [])
    expect(none).toEqual([
      {
        trigger: 'onUpload',
        title: 'Before each upload is saved',
        lines: [
          'Sees the name, type, size, folder and visibility of every upload',
        ],
      },
    ])
    expect(powers(['onUpload'], ['uploads:refuse'])[0].lines).toContain(
      'Can refuse it, with its own message'
    )
    expect(powers(['onUpload'], ['files:organize'])[0].lines).toEqual([
      'Sees the name, type, size, folder and visibility of every upload',
      'Can rename, tag and move it (not into shared folders)',
    ])
    expect(
      powers(['onUpload'], ['files:organize', 'files:delete'])[0].lines
    ).toContain('Can set it to expire and be deleted, if it has no expiry')
    expect(powers(['onUpload'], ['files:share'])[0].lines).toEqual([
      'Sees the name, type, size, folder and visibility of every upload',
      'Can make it private',
    ])
    // A permission that does nothing alone adds no line.
    expect(powers(['onUpload'], ['files:delete'])).toEqual(none)
    for (const permission of PLUGIN_PERMISSIONS)
      expect(PERMISSION_WORDS[permission]).toBeTruthy()
  })
})
