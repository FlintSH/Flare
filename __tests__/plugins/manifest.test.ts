import { describe, expect, it } from 'vitest'

import { listExamples } from '@/lib/plugins/examples'
import { readPlugin, slugify } from '@/lib/plugins/manifest'

const plugin = (
  body: string,
  head = "import { definePlugin } from 'flare-plugin'\n"
) =>
  `${head}export default definePlugin({\n  name: 'Test',\n  version: '1.0.0',\n${body}\n})\n`

const problem = (source: string) => {
  const read = readPlugin(source)
  if (read.ok) throw new Error('Expected a problem')
  return read.problems[0]
}

describe('reading a plugin without running it', () => {
  it('reads every example', async () => {
    for (const example of await listExamples()) {
      expect(example.read.ok, example.key).toBe(true)
      if (!example.read.ok) continue
      expect(example.read.manifest.hooks).toEqual(
        example.key === 'post-to-discord'
          ? ['onFileReady']
          : example.key === 'copy-as-markdown'
            ? []
            : ['onUpload']
      )
      expect(example.read.manifest.actions.length).toBe(
        example.key === 'copy-as-markdown' || example.key === 'post-to-discord'
          ? 1
          : 0
      )
      expect(example.read.manifest.tests.length).toBeGreaterThan(0)
    }
  })

  it('strips types and keeps line numbers', () => {
    const read = readPlugin(
      plugin(
        '  onUpload(upload: { name: string }): { tags: string[] } | void {\n    return { tags: [upload.name as string] }\n  },'
      )
    )
    expect(read.ok).toBe(true)
    if (!read.ok) return
    expect(read.code).not.toContain(': string')
    expect(read.code.split('\n').length).toBe(
      plugin(
        '  onUpload(upload: { name: string }): { tags: string[] } | void {\n    return { tags: [upload.name as string] }\n  },'
      ).split('\n').length
    )
    expect(read.manifest).toMatchObject({
      id: 'test',
      permissions: [],
      settings: {},
      hooks: ['onUpload'],
    })
  })

  it('refuses TypeScript that does more than add types', () => {
    expect(
      problem(`enum Kind { A }\n${plugin('  onUpload() {},')}`)
    ).toMatchObject({
      message: expect.stringContaining('enum'),
      line: 1,
    })
  })

  it('refuses any import but flare-plugin, static or dynamic', () => {
    expect(
      problem(plugin('  onUpload() {},', "import fs from 'node:fs'\n"))
    ).toMatchObject({
      message: 'Plugins can only import flare-plugin, not node:fs',
      line: 1,
    })
    expect(
      problem(plugin("  async onUpload() { await import('x') },"))
    ).toMatchObject({
      message: 'Plugins can only import flare-plugin',
      line: 5,
    })
  })

  it('needs every field but the functions to be written as a literal', () => {
    expect(
      problem(
        `const v = '1.0.0'\nexport default { name: 'Test', version: v, onUpload() {} }`
      )
    ).toMatchObject({
      message: 'version must be written as a literal value',
      line: 2,
    })
    expect(
      problem(
        plugin(
          "  settings: { a: { type: 'text', label: `x${1}` } },\n  onUpload() {},"
        )
      )
    ).toMatchObject({
      message: 'settings.a.label must be written as a literal value',
    })
    expect(problem(plugin('  ...other,\n  onUpload() {},'))).toMatchObject({
      message: 'Write each field out; spreading isn’t read',
    })
  })

  it('names the field that is wrong', () => {
    expect(
      problem(plugin("  permissions: ['files:everything'],\n  onUpload() {},"))
        .message
    ).toContain('permissions')
    expect(problem(plugin("  colour: 'red',\n  onUpload() {},")).message).toBe(
      'unknown field colour'
    )
    expect(problem(plugin('')).message).toBe(
      'A plugin needs onUpload, onFileReady or actions'
    )
    expect(problem(plugin("  version: '1.0',\n  onUpload() {},")).message).toBe(
      'version is written twice'
    )
  })

  it('reads actions, keeping their order and noting only that each runs', () => {
    const read = readPlugin(
      plugin(`  actions: {
    markdown: {
      title: 'Copy as Markdown',
      icon: 'clipboard-copy',
      for: ['IMAGE/*', '.MD', 'image/*'],
      run: (file) => ({ copy: file.name }),
    },
    alt: { title: 'Copy alt text', async run() {} },
  },
  tests: [
    { action: 'markdown', file: { name: 'a.png', type: 'image/png' }, expect: { result: { copy: 'a.png' } } },
  ],`)
    )
    expect(read.ok).toBe(true)
    if (!read.ok) return
    expect(read.manifest.hooks).toEqual([])
    expect(read.manifest.actions).toEqual([
      {
        key: 'markdown',
        title: 'Copy as Markdown',
        icon: 'clipboard-copy',
        for: ['image/*', '.md'],
      },
      { key: 'alt', title: 'Copy alt text', for: [] },
    ])
    expect(read.manifest.tests).toHaveLength(1)
  })

  it('says what is wrong with an action', () => {
    const action = (body: string) =>
      problem(plugin(`  actions: {\n    markdown: { ${body} },\n  },`)).message
    expect(action("title: 'Copy'")).toBe(
      'actions.markdown needs a run function'
    )
    expect(action("title: 'Copy', run: 'copy'")).toBe(
      'actions.markdown.run must be a function'
    )
    expect(action("title: 'Copy', for: [kind], run() {}")).toBe(
      'actions.markdown.for[0] must be written as a literal value'
    )
    expect(action("title: 'Copy', for: ['images'], run() {}")).toBe(
      'actions.markdown.for.0: for lists file types like image/* or application/pdf, or extensions like .md'
    )
    expect(action("title: 'Copy', title: 'Again', run() {}")).toBe(
      'actions.markdown.title is written twice'
    )
    expect(problem(plugin('  actions: [],')).message).toBe(
      'actions must be an object of actions'
    )
    const named = (name: string) =>
      problem(plugin(`  actions: { ${name}: { title: 'A', run() {} } },`))
        .message
    const NAMES =
      'an action’s name starts with a lowercase letter, then up to 39 letters, numbers and dashes'
    expect(named('Copy')).toBe(`actions.Copy: ${NAMES}`)
    expect(named("'__proto__'")).toBe(`actions.__proto__: ${NAMES}`)
    expect(named(`a${'b'.repeat(40)}`)).toBe(
      `actions.a${'b'.repeat(40)}: ${NAMES}`
    )
    expect(
      problem(
        plugin(
          "  actions: { a: { title: 'A', run() {} }, a: { title: 'B', run() {} } },"
        )
      ).message
    ).toBe('actions.a is written twice')
    // Names an object already has are an action's own, or no action at all.
    const own = readPlugin(
      plugin(
        "  actions: { constructor: { title: 'C', run() {} }, toString: { title: 'S', run() {} } },"
      )
    )
    expect(own.ok && own.manifest.actions.map((entry) => entry.key)).toEqual([
      'constructor',
      'toString',
    ])
    expect(
      problem(
        plugin(
          "  actions: { a: { title: 'A', run() {} } },\n  tests: [{ action: 'toString', file: { name: 'a', type: 'b/c' }, expect: null }],"
        )
      ).message
    ).toBe('tests: no action is named toString')
    expect(
      problem(
        plugin(
          "  actions: { a: { title: 'A', run() {} } },\n  tests: [{ action: 'b', file: { name: 'a', type: 'b/c' }, expect: null }],"
        )
      ).message
    ).toBe('tests: no action is named b')
    expect(
      problem(
        plugin(
          `  actions: { ${['a', 'b', 'c', 'd', 'e', 'f'].map((key) => `${key}: { title: 'A', run() {} }`).join(', ')} },`
        )
      ).message
    ).toBe('actions: A plugin has at most 5 actions')
  })

  it('says when a field needs a newer Flare', () => {
    expect(
      problem(plugin("  requires: { flare: '99' },\n  onUpload() {},")).message
    ).toMatch(/^Needs Flare 99 or later/)
  })

  it('reports syntax errors with their place', () => {
    expect(problem('export default {\n  name: ,\n}')).toMatchObject({ line: 2 })
  })

  it('makes a default id from the name', () => {
    expect(slugify('Sort screenshots!')).toBe('sort-screenshots')
    expect(slugify('Ünïcode  Thing')).toBe('unicode-thing')
    expect(slugify('???')).toBe('plugin')
  })
})
