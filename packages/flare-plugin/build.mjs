/**
 * Builds the `flare-plugin` npm package into `dist/`, from Flare's own plugin
 * code: `pnpm build:plugin-package`. `dist/` is the package as it would be
 * published.
 *
 * - `cli.mjs`: `src/cli.ts` bundled with the modules Flare reads and tests
 *   plugins with. Anything that needs Flare's database or server fails the
 *   build instead of being bundled; QuickJS and amaro stay dependencies.
 * - `host.mjs`: the sandbox host, copied as Flare runs it.
 * - `index.d.ts`: the `flare-plugin` types, as `plugin_guide` hands them out.
 * - `index.mjs`, `README.md`, `LICENSE`, and a `package.json` whose version
 *   is Flare's.
 */
import {
  copyFileSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'rolldown'

const here = dirname(fileURLToPath(import.meta.url))
const repo = join(here, '..', '..')
const flare = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8'))

/** Installed with the package, at the versions Flare pins. */
const DEPENDENCIES = [
  '@jitl/quickjs-wasmfile-release-sync',
  'amaro',
  'quickjs-emscripten-core',
]

/** What only Flare's server has. A module that imports one can't be in the package. */
const SERVER_ONLY = [
  /^@prisma\/client(\/|$)/,
  /^@\/lib\/database\//,
  /^@\/lib\/audit(\/|$)/,
  /^@\/lib\/auth(\/|$)/,
  /^next(-auth)?(\/|$)/,
  /^pino(\/|$)/,
]

/** Flare's logger writes with pino; the package's writes to stderr. */
const LOGGER = join(here, 'src', 'logger.ts')

const serverOnly = {
  name: 'flare-plugin:server-only',
  resolveId(source, importer) {
    if (source === '@/lib/logger') return LOGGER
    if (SERVER_ONLY.some((pattern) => pattern.test(source)))
      this.error(
        `${relative(repo, importer ?? '')} imports ${source}, which needs Flare's server. Keep it out of what the package bundles.`
      )
    return null
  },
}

/** Bundles `input` the way the package's files are bundled. */
export function bundle(input, output) {
  return build({
    input,
    platform: 'node',
    tsconfig: join(repo, 'tsconfig.json'),
    external: DEPENDENCIES,
    plugins: [serverOnly],
    output: { format: 'esm', codeSplitting: false, ...output },
    write: Boolean(output.file),
  })
}

/** Builds the package into `dist`. */
export async function buildPackage(dist = join(here, 'dist')) {
  rmSync(dist, { recursive: true, force: true })
  mkdirSync(dist, { recursive: true })

  await bundle(join(here, 'src', 'cli.ts'), {
    file: join(dist, 'cli.mjs'),
    banner: '#!/usr/bin/env node',
  })

  // The types come from the same function as plugin_guide's.
  const types = await bundle(join(repo, 'lib', 'plugins', 'types.ts'), {})
  const { standaloneTypes } = await import(
    `data:text/javascript;base64,${Buffer.from(types.output[0].code).toString('base64')}`
  )
  writeFileSync(
    join(dist, 'index.d.ts'),
    standaloneTypes(
      readFileSync(join(repo, 'lib', 'plugins', 'sdk.ts'), 'utf8'),
      { version: flare.version, form: 'module' }
    )
  )

  copyFileSync(
    join(repo, 'scripts', 'plugins', 'host.mjs'),
    join(dist, 'host.mjs')
  )
  copyFileSync(join(here, 'src', 'index.mjs'), join(dist, 'index.mjs'))
  copyFileSync(join(here, 'README.md'), join(dist, 'README.md'))
  copyFileSync(join(repo, 'LICENSE'), join(dist, 'LICENSE'))

  const manifest = {
    name: 'flare-plugin',
    version: flare.version,
    description: 'Types for Flare plugins, and a command that runs their tests',
    keywords: ['flare', 'flare-plugin', 'plugin'],
    license: flare.license,
    homepage: 'https://flintsh.github.io/Flare/admin/write-plugins.html',
    repository: {
      type: 'git',
      url: flare.repository.url,
      directory: 'packages/flare-plugin',
    },
    type: 'module',
    bin: { 'flare-plugin': 'cli.mjs' },
    exports: { '.': { types: './index.d.ts', default: './index.mjs' } },
    types: './index.d.ts',
    engines: { node: '>=22.13' },
    dependencies: Object.fromEntries(
      DEPENDENCIES.map((name) => {
        const version = flare.dependencies[name]
        if (!/^\d+\.\d+\.\d+$/.test(version ?? ''))
          throw new Error(
            `Flare should pin ${name} to one version, not ${version}`
          )
        return [name, version]
      })
    ),
  }
  writeFileSync(
    join(dist, 'package.json'),
    `${JSON.stringify(manifest, null, 2)}\n`
  )
  return manifest
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const { version } = await buildPackage()
  console.log(`Built flare-plugin ${version} in packages/flare-plugin/dist`)
}
