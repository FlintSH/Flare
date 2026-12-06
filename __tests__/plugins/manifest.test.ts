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
        example.key === 'post-to-discord' ? ['onFileReady'] : ['onUpload']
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
      'A plugin needs onUpload or onFileReady'
    )
    expect(problem(plugin("  version: '1.0',\n  onUpload() {},")).message).toBe(
      'version is written twice'
    )
  })

  it('says when a field needs a newer Flare', () => {
    expect(problem(plugin('  actions: {},\n  onUpload() {},')).message).toBe(
      'actions need a newer version of Flare.'
    )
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
