import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import ts from 'typescript'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { EXAMPLES, readExample } from '@/lib/plugins/examples'
import { pluginGuide, pluginTypes } from '@/lib/plugins/guide'
import { PLUGIN_ICONS } from '@/lib/plugins/icons'
import { TSCONFIG, standaloneTypes } from '@/lib/plugins/types'
import { getBuildInfo } from '@/lib/releases'

let sdk: string
let scratch: string

beforeAll(async () => {
  sdk = await readFile(
    path.join(process.cwd(), 'lib', 'plugins', 'sdk.ts'),
    'utf8'
  )
  scratch = await mkdtemp(path.join(tmpdir(), 'flare-plugin-types-'))
})

afterAll(() => rm(scratch, { recursive: true, force: true }))

const WRONG = `import { definePlugin } from 'flare-plugin'

export default definePlugin({
  id: 'wrong',
  name: 'Wrong',
  version: '1.0.0',
  permissions: ['files:everything'],
  onUpload(upload) {
    return { tags: upload.size }
  },
})
`

/**
 * Type-checks plugin files in a project of their own, as `tsc -p` would
 * with the tsconfig.json the handbook gives, and `types` placed where `form`
 * goes: in `node_modules/flare-plugin` as the package installs it, or
 * dropped in beside them.
 */
async function typeCheck(
  form: 'module' | 'ambient',
  plugins: Record<string, string>
) {
  const dir = await mkdtemp(path.join(scratch, `${form}-`))
  const types = standaloneTypes(sdk, { version: '9.9.9', form })
  if (form === 'module') {
    const pkg = path.join(dir, 'node_modules', 'flare-plugin')
    await mkdir(pkg, { recursive: true })
    await writeFile(path.join(pkg, 'index.d.ts'), types)
    await writeFile(
      path.join(pkg, 'package.json'),
      JSON.stringify({ name: 'flare-plugin', types: './index.d.ts' })
    )
  } else {
    await writeFile(path.join(dir, 'flare-plugin.d.ts'), types)
  }
  for (const [name, source] of Object.entries(plugins)) {
    // react-doctor-disable-next-line react-doctor/async-await-in-loop -- a few small files
    await writeFile(path.join(dir, name), source)
  }
  const config = ts.parseJsonConfigFileContent(TSCONFIG, ts.sys, dir)
  expect(config.errors).toEqual([])
  const program = ts.createProgram(config.fileNames, {
    ...config.options,
    noEmit: true,
  })
  return ts.getPreEmitDiagnostics(program).map((diagnostic) => ({
    file: diagnostic.file && path.basename(diagnostic.file.fileName),
    message: ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'),
  }))
}

describe('the flare-plugin types', () => {
  it('stand alone, with this Flare’s version and the icons written out', async () => {
    const types = await pluginTypes('module')
    expect(types).toBe(
      standaloneTypes(sdk, { version: getBuildInfo().version, form: 'module' })
    )
    expect(types).toContain(`Flare ${getBuildInfo().version}'s plugins`)
    expect(types).toContain(
      `export type PluginIcon = ${PLUGIN_ICONS.map((icon) => `'${icon}'`).join(' | ')}`
    )
    expect(types).not.toContain("from './icons'")
    // The internal header, about where the sandbox lives, stays behind.
    expect(types).not.toContain('scripts/plugins/host.mjs')
    expect((await pluginGuide()).types).toBe(types)
  })

  it('declare the module itself when they are to be dropped into a project', async () => {
    const types = await pluginTypes('ambient')
    expect(types).toContain("declare module 'flare-plugin' {")
    expect(types).toContain(
      `with this tsconfig.json:\n * ${JSON.stringify(TSCONFIG)}`
    )
    expect(types).toContain('  export function definePlugin<')
    expect(types).not.toMatch(/^\s*export declare /m)
  })

  it('are the same from a checkout with CRLF line endings', () => {
    for (const form of ['module', 'ambient'] as const)
      expect(
        standaloneTypes(sdk.replace(/\n/g, '\r\n'), {
          version: '1.0.0',
          form,
        })
      ).toBe(standaloneTypes(sdk, { version: '1.0.0', form }))
  })

  it('refuse to stand alone from an sdk.ts they don’t recognise', () => {
    expect(() =>
      standaloneTypes('export interface Plugin {}', {
        version: '1.0.0',
        form: 'module',
      })
    ).toThrow('sdk.ts no longer starts the way standaloneTypes expects')
  })

  it('are checked with the tsconfig.json the handbook and README give', async () => {
    for (const file of [
      ['docs', 'site', 'admin', 'write-plugins.md'],
      ['packages', 'flare-plugin', 'README.md'],
    ]) {
      // react-doctor-disable-next-line react-doctor/async-await-in-loop -- two files
      const text = await readFile(path.join(process.cwd(), ...file), 'utf8')
      const blocks = [...text.matchAll(/```json\n([\s\S]*?)```/g)]
        .map(([, json]) => JSON.parse(json))
        .filter((json) => 'compilerOptions' in json)
      expect(blocks, file.join('/')).toEqual([TSCONFIG])
    }
  })

  for (const form of ['module', 'ambient'] as const)
    it(`type-check every example, and catch a wrong plugin, as the ${form} file`, async () => {
      const examples = Object.fromEntries(
        await Promise.all(
          EXAMPLES.map(async (key) => [
            `${key}.ts`,
            (await readExample(key)).source,
          ])
        )
      )
      expect(await typeCheck(form, examples)).toEqual([])
      const problems = await typeCheck(form, { 'wrong.ts': WRONG })
      expect(problems.map((problem) => problem.file)).toEqual([
        'wrong.ts',
        'wrong.ts',
      ])
      expect(problems[0].message).toContain(
        `Type '"files:everything"' is not assignable to type 'PluginPermission'`
      )
    })
})
