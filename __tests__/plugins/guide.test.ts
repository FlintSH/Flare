import { describe, expect, it } from 'vitest'

import { TOOL_NAMES } from '@/lib/mcp/catalog'
import { EXAMPLES } from '@/lib/plugins/examples'
import { pluginGuide } from '@/lib/plugins/guide'
import { PLUGIN_ICONS } from '@/lib/plugins/icons'
import { PLUGIN_HOOKS, PLUGIN_PERMISSIONS } from '@/lib/plugins/manifest'

describe('plugin_guide', () => {
  it('names every permission, hook and setting type Flare reads', async () => {
    const { guide } = await pluginGuide()
    for (const permission of PLUGIN_PERMISSIONS)
      expect(guide).toContain(`\`${permission}\``)
    for (const hook of PLUGIN_HOOKS) expect(guide).toContain(`## ${hook}(`)
    expect(guide).toContain('## actions')
    expect(guide).toContain('`{ copy: text }`')
    for (const type of [
      'text',
      'number',
      'boolean',
      'select',
      'list',
      'folder',
      'secret',
    ])
      expect(guide).toContain(`- \`${type}\`:`)
    for (const icon of PLUGIN_ICONS) expect(guide).toContain(`\`${icon}\``)
  })

  it('points only at tools that exist', async () => {
    const { guide } = await pluginGuide()
    const named = [...guide.matchAll(/`([a-z]+(?:_[a-z]+)+)`/g)]
      .map((match) => match[1])
      .filter((name) => /plugin/.test(name) && name !== 'plugin_id')
    expect(named.length).toBeGreaterThan(4)
    for (const name of named)
      expect(TOOL_NAMES as readonly string[], name).toContain(name)
  })

  it('hands over the types standing alone, with the icons written out', async () => {
    const { types } = await pluginGuide()
    expect(types).not.toContain("from './icons'")
    expect(types).toContain(
      `export type PluginIcon = ${PLUGIN_ICONS.map((icon) => `'${icon}'`).join(' | ')}`
    )
    expect(types).toContain('export interface PluginContext')
  })

  it('includes every plugin that comes with Flare, with its source', async () => {
    const { examples } = await pluginGuide()
    expect(examples.map((example) => example.key)).toEqual([...EXAMPLES])
    for (const example of examples)
      expect(example.source).toContain('definePlugin(')
  })

  it('writes plainly, without long dashes', async () => {
    const { guide } = await pluginGuide()
    expect(guide).not.toMatch(/[–—]/)
  })
})
