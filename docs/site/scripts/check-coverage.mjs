import { glob, readFile, readdir } from 'node:fs/promises'
import { stripTypeScriptTypes } from 'node:module'
import { dirname, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { anchor } from '../../../scripts/releases/notes.mjs'

const site = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const repo = resolve(site, '../..')
const read = (path) => readFile(resolve(repo, path), 'utf8')
async function walk(dir) {
  return (await readdir(dir, { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile())
    .map((entry) => resolve(entry.parentPath, entry.name))
}
const errors = []
const spec = JSON.parse(await read('docs/site/public/openapi.json'))
// A data: URL module cannot resolve imports, so the app modules loaded this way
// import nothing but types and Node's own modules.
const importTypeScript = async (path) =>
  import(
    `data:text/javascript;base64,${Buffer.from(stripTypeScriptTypes(await read(path))).toString('base64')}`
  )
const { API_SCOPES, requestPermissions, requiredApiScope } =
  await importTypeScript('lib/integrations/bearer-routes.ts')
const { ALL_PERMISSIONS } = await importTypeScript('lib/permissions/catalog.ts')
const { CHILD_SCRIPTS } = await importTypeScript('lib/runtime/child-scripts.ts')
const operations = new Set()
for (const file of (await walk(resolve(repo, 'app/api'))).filter((file) =>
  file.endsWith('/route.ts')
)) {
  const path =
    '/' +
    relative(resolve(repo, 'app'), file)
      .replace(/\/route\.ts$/, '')
      .replace(/\[\.{3}([^\]]+)\]/g, '{$1}')
      .replace(/\[([^\]]+)\]/g, '{$1}')
  const source = await readFile(file, 'utf8')
  const methods = [
    ...source.matchAll(
      /export\s+(?:(?:async\s+)?function|const)\s+(GET|POST|PUT|PATCH|DELETE|OPTIONS|HEAD)\b/g
    ),
  ].map((match) => match[1])
  const examplePath = path
    .replace(/\{partNumber\}/g, '1')
    .replace(/\{[^}]+\}/g, 'example-id')
  for (const method of methods) {
    const scope = requiredApiScope(method, examplePath)
    if (!scope) continue
    operations.add(`${method.toLowerCase()} ${path}`)
    const operation = spec.paths?.[path]?.[method.toLowerCase()]
    if (!operation)
      errors.push(`Named-token route missing in OpenAPI: ${method} ${path}`)
    else if (operation['x-flare-scope'] !== scope)
      errors.push(
        `Wrong OpenAPI scope for ${method} ${path}: expected ${scope}`
      )
    if (operation) {
      const permissions = requestPermissions(method, examplePath)
      if (
        JSON.stringify(operation['x-flare-permissions']) !==
        JSON.stringify(permissions)
      )
        errors.push(
          `Wrong OpenAPI role permissions for ${method} ${path}: expected ${permissions}`
        )
    }
  }
}
for (const [path, entry] of Object.entries(spec.paths || {})) {
  for (const method of Object.keys(entry).filter((method) =>
    ['get', 'post', 'put', 'patch', 'delete', 'head', 'options'].includes(
      method
    )
  )) {
    if (!operations.has(`${method} ${path}`))
      errors.push(
        `OpenAPI claims unsupported named-token operation: ${method} ${path}`
      )
  }
}

// A name counts on any page. The changelog and the contributor guide aren't
// where people look one up.
const pages = await Array.fromAsync(
  glob('**/*.md', {
    cwd: site,
    exclude: ['node_modules', '.vitepress', '{changelog,contributing}.md'],
  })
)
const handbook = (
  await Promise.all(pages.map((page) => read(resolve(site, page))))
).join('\n')
const named = new Set(handbook.match(/\w+(?:[.:]\w+)*/g))

// Flare's own options start with FLARE_. Any other name belongs to a library,
// the platform or a test runner, except those the example .env sets. The image
// runs what is in these folders and the child scripts.
const options = new Set((await read('.env.example')).match(/^\w+(?==)/gm))
const inImage = []
for (const folder of [
  ...['app', 'client', 'components', 'docker', 'hooks', 'lib', 'server'],
  ...CHILD_SCRIPTS.map((script) => dirname(script)),
])
  inImage.push(...(await walk(resolve(repo, folder))))
for (const file of inImage)
  for (const [name] of (await read(file)).matchAll(
    /\bFLARE_[A-Z0-9]+(?:_[A-Z0-9]+)*\b/g
  ))
    options.add(name)
// The build arguments are settled before anybody runs the image.
for (const [, name] of (await read('Dockerfile')).matchAll(/^ARG (\w+)/gm))
  options.delete(name)
for (const name of [...options, ...ALL_PERMISSIONS, ...API_SCOPES])
  if (!named.has(name)) errors.push(`The handbook never names ${name}`)
for (const [token] of handbook.matchAll(/\bfl[racf]_(?!YOUR_)\w+/g))
  errors.push(
    `The handbook prints ${token.slice(0, 8)}…, not an example like flr_YOUR_TOKEN`
  )

// Links into the handbook from the app, the image and the README. The build
// checks only those between the handbook's own pages.
const links =
  /(?:getDocumentationUrl\([\s\w.()]+,\s*'|flintsh\.github\.io\/Flare\/(?!versions\/|rolling\/)|docs\/site\/(?=[\w/-]+\.md))([\w/-]*)(?:\.html|\.md)?(?:#([\w-]+))?/g
for (const file of [
  ...inImage,
  ...['README.md', 'AGENTS.md', 'docker-compose.yml', '.env.example'].map(
    (name) => resolve(repo, name)
  ),
])
  for (const [, path, hash] of (await read(file)).matchAll(links)) {
    const page = `${path.replace(/(^|\/)$/, '$1index')}.md`
    const text = await readFile(resolve(site, page), 'utf8').catch(() => '')
    const ids = [...text.matchAll(/^#+ (.+?)(?: \{#(.+)\})?$/gm)].map(
      ([, heading, id]) => id ?? anchor(heading)
    )
    if (!text || (hash && !ids.includes(hash)))
      errors.push(
        `${relative(repo, file)} links to ${page}${hash ? `#${hash}` : ''}, which isn't there`
      )
  }

if (errors.length) {
  console.error(errors.join('\n'))
  process.exit(1)
}
console.log(
  `The handbook matches ${operations.size} named-token operations, ${options.size} environment options, ${ALL_PERMISSIONS.length} permissions and ${API_SCOPES.length} scopes.`
)
