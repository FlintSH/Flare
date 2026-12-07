/**
 * The `flare-plugin` types as one file that stands alone: `sdk.ts` with its
 * internal header left out and the icon list written out. What
 * `plugin_guide`, `GET /api/plugins/types` and the npm package hand out, so
 * all three always match the Flare they come from.
 */
import { PLUGIN_ICONS } from './icons'

/**
 * The tsconfig.json plugins are checked with, beside the types file or with
 * the package installed. Without `target`, TypeScript checks against ES5;
 * without `module`, it can't find an installed package.
 */
export const TSCONFIG = {
  compilerOptions: { target: 'es2022', module: 'nodenext', strict: true },
}

const HEADER = /^\/\*\*[\s\S]*?\*\/\n/
const ICONS =
  /import type \{ PluginIcon \} from '\.\/icons'\n\nexport type \{ PluginIcon \}/

/**
 * `module` is a declaration file for the npm package, or for an agent to
 * read. `ambient` declares the `flare-plugin` module itself, so the file
 * works dropped into any TypeScript project, with no package installed.
 */
export function standaloneTypes(
  source: string,
  { version, form }: { version: string; form: 'module' | 'ambient' }
) {
  // A Windows checkout can have CRLF line endings.
  const sdk = source.replace(/\r\n/g, '\n')
  if (!HEADER.test(sdk) || !ICONS.test(sdk))
    throw new Error('sdk.ts no longer starts the way standaloneTypes expects')
  const icons = PLUGIN_ICONS.map((icon) => `'${icon}'`).join(' | ')
  const body = sdk
    .replace(HEADER, '')
    .replace(
      ICONS,
      `/** The icons a plugin can name. */\nexport type PluginIcon = ${icons}`
    )
    .trim()
  const where =
    form === 'ambient'
      ? ` * Keep it beside your plugins, with this tsconfig.json:\n * ${JSON.stringify(TSCONFIG)}\n`
      : ''
  const header = `/**
 * flare-plugin: the types of Flare ${version}'s plugins.
${where} * https://flintsh.github.io/Flare/admin/write-plugins.html
 */
`
  if (form === 'module') return `${header}${body}\n`
  // Inside a module declaration everything is already a declaration.
  const inner = body
    .replace(/^export declare /gm, 'export ')
    .split('\n')
    .map((line) => (line ? `  ${line}` : line))
    .join('\n')
  return `${header}declare module 'flare-plugin' {\n${inner}\n}\n`
}
