import { describe, expect, it } from 'vitest'

import type { PluginPermission } from '@/lib/plugins/manifest'
import { PLUGIN_PERMISSIONS } from '@/lib/plugins/manifest'
import { actionFits, filesWords } from '@/lib/plugins/menu'
import {
  PERMISSION_WORDS,
  personalSummary,
  powers,
  runsFor,
} from '@/lib/plugins/policy'
import {
  type CaseRun,
  combineChanges,
  describeCase,
  describeChangedFields,
  judgeCase,
  readActionResult,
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

  it('says who a plugin runs for', () => {
    expect(runsFor(['onUpload'], [])).toBe('Runs for everyone’s uploads')
    expect(runsFor([], [{}])).toBe('Runs for everyone, on their own files')
    expect(runsFor(['onFileReady'], [], 'opt-in')).toBe(
      'Runs for the people who turn it on, on their own uploads'
    )
    expect(runsFor([], [{}], 'opt-in')).toBe(
      'Runs for the people who turn it on, on their own files'
    )
  })

  it('tells a person what a plugin does to their files, from its grants only', () => {
    expect(
      personalSummary(['onUpload'], ['uploads:refuse', 'files:organize'])
    ).toBe(
      'Runs before your uploads are saved. Can refuse an upload and rename, tag and move them.'
    )
    expect(
      personalSummary(
        ['onFileReady'],
        ['files:organize', 'files:delete'],
        ['discord.com']
      )
    ).toBe(
      'Runs after your new files are ready. Can tag and move them, set them to expire and send their details to discord.com.'
    )
    expect(
      personalSummary([], [], ['example.org'], [{ title: 'Copy as Markdown' }])
    ).toBe(
      'Runs when you pick Copy as Markdown. Can send their details to example.org after asking you and copy text for you or show you a message.'
    )
    // Granted nothing that changes or sends: it says so.
    expect(personalSummary(['onUpload'], [])).toBe(
      'Runs before your uploads are saved. Changes nothing and sends nothing.'
    )
    // Permissions do nothing without a hook that could use them.
    expect(personalSummary([], ['files:share'], [], [{ title: 'Peek' }])).toBe(
      'Runs when you pick Peek. Can copy text for you or show you a message.'
    )
  })
})

describe('what an action returns', () => {
  it('takes nothing, text to copy or a message to show', () => {
    expect(readActionResult(undefined)).toEqual({ ok: true, result: null })
    expect(readActionResult(null)).toEqual({ ok: true, result: null })
    expect(readActionResult({ copy: '![a](b)' })).toEqual({
      ok: true,
      result: { copy: '![a](b)' },
    })
    // A message is trimmed; copied text is kept exactly as written.
    expect(readActionResult({ toast: '  Posted  ' })).toEqual({
      ok: true,
      result: { toast: 'Posted' },
    })
    expect(readActionResult({ copy: ' a\n' })).toEqual({
      ok: true,
      result: { copy: ' a\n' },
    })
  })

  it('fails anything else, saying why', () => {
    const fails = (value: unknown) => {
      const read = readActionResult(value)
      expect(read.ok).toBe(false)
      return read.ok ? '' : read.message
    }
    expect(fails({ copy: 'a', toast: 'b' })).toMatch(/returns \{ copy/)
    expect(fails('text')).toMatch(/returns \{ copy/)
    expect(fails([{ copy: 'a' }])).toMatch(/returns \{ copy/)
    expect(fails({ copy: 3 })).toMatch(/returns \{ copy/)
    expect(fails({ copy: '' })).toBe('copy is empty')
    expect(fails({ toast: '   ' })).toBe('toast is empty')
    expect(fails({ copy: 'a'.repeat(10_001) })).toBe(
      'copy is longer than 10,000 characters'
    )
    expect(fails({ toast: 'a'.repeat(121) })).toBe(
      'toast is longer than 120 characters'
    )
    expect(readActionResult({ copy: 'a'.repeat(10_000) }).ok).toBe(true)
    expect(readActionResult({ toast: 'a'.repeat(120) }).ok).toBe(true)
  })
})

describe('judging an action case', () => {
  const file = { name: 'cat.png', type: 'image/png' }
  const done = (
    result: { copy: string } | { toast: string } | null,
    requests: Array<{ method: string; host: string; status: number }> = []
  ): CaseRun => ({
    status: 'action',
    ending: 'done',
    result,
    requests,
    logs: [],
  })
  const failed: CaseRun = {
    status: 'action',
    ending: 'failed',
    result: null,
    message: 'No alt text',
    line: 4,
    requests: [],
    logs: [],
  }

  it('compares what it handed back', () => {
    const test = {
      action: 'markdown',
      file,
      expect: { result: { copy: '![cat.png](x)' } },
    }
    expect(judgeCase(test, done({ copy: '![cat.png](x)' }))).toMatchObject({
      pass: true,
      got: 'Copied “![cat.png](x)”',
    })
    expect(judgeCase(test, done({ copy: '[cat.png](x)' }))).toMatchObject({
      pass: false,
      detail: 'Expected: Copies “![cat.png](x)”',
    })
    expect(judgeCase(test, done({ toast: '![cat.png](x)' })).pass).toBe(false)
    expect(judgeCase(test, done(null))).toMatchObject({
      pass: false,
      got: 'Nothing',
    })
  })

  it('expects nothing, a failure, or just that it finished', () => {
    const nothing = { action: 'markdown', file, expect: null }
    expect(judgeCase(nothing, done(null)).pass).toBe(true)
    expect(judgeCase(nothing, done({ toast: 'Hi' }))).toMatchObject({
      pass: false,
      detail: 'Expected nothing',
    })
    expect(judgeCase(nothing, failed).pass).toBe(false)

    const fails = {
      action: 'markdown',
      file,
      expect: { outcome: 'failed' as const },
    }
    expect(judgeCase(fails, failed)).toMatchObject({
      pass: true,
      got: 'Failed: No alt text (line 4)',
    })
    expect(judgeCase(fails, done(null))).toMatchObject({
      pass: false,
      detail: 'Expected it to end failed',
    })

    const finishes = {
      action: 'markdown',
      file,
      expect: { outcome: 'done' as const },
    }
    expect(judgeCase(finishes, done({ toast: 'Hi' })).pass).toBe(true)
  })

  it('compares the requests it sent, then what it handed back', () => {
    const post = { method: 'POST', host: 'discord.com', status: 204 }
    const test = {
      action: 'post',
      file,
      expect: {
        requests: [{ method: 'POST' as const, host: 'discord.com' }],
        result: { toast: 'Posted to Discord' },
      },
    }
    expect(
      judgeCase(test, done({ toast: 'Posted to Discord' }, [post]))
    ).toMatchObject({
      pass: true,
      got: 'POST to discord.com (204), then showed “Posted to Discord”',
    })
    expect(judgeCase(test, done({ toast: 'Posted to Discord' }))).toMatchObject(
      { pass: false, detail: 'Expected: POST to discord.com' }
    )
    // Expecting nothing means nothing sent too.
    expect(
      judgeCase({ action: 'post', file, expect: null }, done(null, [post]))
    ).toMatchObject({
      pass: false,
      got: 'POST to discord.com (204), then done',
      detail: 'Expected nothing',
    })
  })

  it('never passes a case run by the wrong kind of hook', () => {
    expect(
      judgeCase(
        { action: 'markdown', file, expect: null },
        {
          status: 'ok',
          outcome: { changes: {} },
          logs: [],
        }
      )
    ).toMatchObject({ pass: false, detail: 'Expected an action to run' })
    expect(judgeCase({ upload: file, expect: null }, done(null))).toMatchObject(
      { pass: false, detail: 'Expected a hook to run' }
    )
  })

  it('reads as the action on the sample file', () => {
    expect(
      describeCase(
        {
          name: 'A private image',
          action: 'markdown',
          file: { ...file, visibility: 'private' },
          expect: {
            result: { copy: '[cat.png](https://flare.example/test/cat.png)' },
          },
        },
        {},
        [{ key: 'markdown', title: 'Copy as Markdown', for: ['image/*'] }]
      )
    ).toEqual({
      name: 'A private image',
      input: 'Copy as Markdown on cat.png, private',
      expected: 'Copies “[cat.png](https://flare.example/test/cat.png)”',
    })
  })
})

describe('where an action appears', () => {
  const png = { type: 'image/png', name: 'Cat.PNG' }
  it('matches types, type families and extensions, ignoring case', () => {
    expect(actionFits([], png)).toBe(true)
    expect(actionFits(['image/*'], png)).toBe(true)
    expect(actionFits(['image/png'], png)).toBe(true)
    expect(actionFits(['.png'], png)).toBe(true)
    expect(actionFits(['video/*', '.md'], png)).toBe(false)
    expect(actionFits(['image/jpeg'], png)).toBe(false)
    // An extension is a suffix after something, not the whole name.
    expect(actionFits(['.md'], { type: 'text/plain', name: '.md' })).toBe(false)
    expect(actionFits(['image/*'], { type: 'imagery/x', name: 'a' })).toBe(
      false
    )
  })

  it('names the files it appears on', () => {
    expect(filesWords([])).toBe('files')
    expect(filesWords(['image/*'])).toBe('images')
    expect(filesWords(['image/*', 'application/pdf'])).toBe('images or PDFs')
    expect(filesWords(['image/*', 'video/*', '.md'])).toBe(
      'images, videos or .md files'
    )
  })

  it('reviews each action in its own block', () => {
    const blocks = powers(
      ['onUpload'],
      ['uploads:refuse'],
      [],
      [
        { key: 'markdown', title: 'Copy as Markdown', for: ['image/*'] },
        { key: 'post', title: 'Post', for: [] },
      ]
    )
    expect(blocks.map((block) => block.trigger)).toEqual([
      'onUpload',
      'action:markdown',
      'action:post',
    ])
    expect(blocks[1]).toEqual({
      trigger: 'action:markdown',
      title: 'When someone picks Copy as Markdown on one of their own images',
      lines: [
        'Sees that file’s name, type, size, folder and visibility',
        'Gets its links, even if it’s private, but only the page of a file with a password',
        'Can copy text for them or show them a message',
      ],
    })
    expect(blocks[2].title).toBe(
      'When someone picks Post on one of their own files'
    )
  })

  it('says an action can send to the plugin’s hosts, after asking', () => {
    const [block] = powers(
      [],
      [],
      ['discord.com', 'hooks.example.org'],
      [{ key: 'post', title: 'Post to Discord', for: ['image/*'] }]
    )
    expect(block.lines).toEqual([
      'Sees that file’s name, type, size, folder and visibility',
      'Gets its links, even if it’s private, but only the page of a file with a password',
      'Can send any of this to discord.com and hooks.example.org, after asking them',
      'Can copy text for them or show them a message',
    ])
  })
})
