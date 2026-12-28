import babel from '@rolldown/plugin-babel'
import react, { reactCompilerPreset } from '@vitejs/plugin-react'
import { existsSync, globSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import path from 'node:path'
import { type Plugin, defineConfig, normalizePath } from 'vite'

import {
  SHARE_ISLAND_ENTRY,
  SHARE_ISLAND_EXPORTS,
} from './server/html/manifest'

const rootDir = import.meta.dirname
const cores = availableParallelism()
const memory =
  Math.min(process.availableMemory(), process.constrainedMemory() || Infinity) /
  1024 ** 3
// Leave space for Vite itself on small builders, even when CI skips tsc.
const workers = Math.min(cores, 8, Math.floor((memory - 1.5) * 2))

/**
 * Start the package build with tsc. On larger builders Vite can transform
 * modules during an incremental check. buildEnd runs before Vite empties
 * dist/client, so a failed check still leaves the last build intact.
 */
export function checkTypes(
  options: {
    root?: string
    cores?: number
    memory?: number
    env?: NodeJS.ProcessEnv
  } = {}
): Plugin | false {
  const env = options.env ?? process.env
  if (env.FLARE_PACKAGE_BUILD !== '1' || env.FLARE_SKIP_BUILD_TYPECHECK === '1')
    return false

  const dir = options.root ?? rootDir
  const availableCores = options.cores ?? cores
  const availableMemory = options.memory ?? memory
  let checking: Promise<number>
  async function finish(error?: Error) {
    if ((await checking) !== 0 && !error)
      throw new Error('Type checking failed')
  }

  return {
    name: 'flare:check-types',
    apply: 'build',
    buildStart() {
      const parallel =
        availableCores > 1 &&
        availableMemory >= 8 &&
        existsSync(path.join(dir, 'tsconfig.tsbuildinfo'))
      checking = Bun.spawn(['bun', '--bun', 'x', 'tsc', '--noEmit'], {
        cwd: dir,
        stdio: ['inherit', 'inherit', 'inherit'],
      }).exited
      if (!parallel) return finish()
    },
    buildEnd: finish,
  }
}

async function reactCompiler() {
  const plugin = await babel({
    presets: [reactCompilerPreset()],
    parallel: process.env.NODE_ENV === 'production' && workers > 1 && workers,
  })
  const hook = plugin.transform
  if (hook && typeof hook !== 'function') hook.cache = true
  return plugin
}

/** Match exact files. A prefix like ui/alert also catches ui/alert-dialog. */
function sourceFiles(...files: string[]) {
  const paths = new Set(
    files.map((file) => normalizePath(path.resolve(rootDir, file)))
  )
  return (id: string) => paths.has(normalizePath(id))
}

/**
 * Share pages call the island's exports and load a viewer on demand.
 * Check the exports and what each public page has to download.
 */
function checkClientChunks(): Plugin {
  const entryId = path.resolve(rootDir, SHARE_ISLAND_ENTRY)
  return {
    name: 'flare:client-chunks',
    apply: 'build',
    generateBundle(_options, bundle) {
      const entry = Object.values(bundle).find(
        (output) =>
          output.type === 'chunk' &&
          output.isEntry &&
          output.facadeModuleId === entryId
      )
      if (!entry || entry.type !== 'chunk') {
        this.error(`The build has no entry chunk for ${SHARE_ISLAND_ENTRY}.`)
      }
      const missing = SHARE_ISLAND_EXPORTS.filter(
        (name) => !entry.exports.includes(name)
      )
      if (missing.length > 0) {
        this.error(
          `${entry.fileName} doesn't export ${missing.join(', ')}, which share pages call after importing ${SHARE_ISLAND_ENTRY}. It exports: ${entry.exports.join(', ') || 'nothing'}.`
        )
      }

      // The OCR import can resolve to a common chunk. Check the actual
      // targets of the island's imports, whatever the bundler names them.
      const viewers = new Set([entry.fileName, ...entry.dynamicImports])
      const loads = (fileName: string, seen = new Set<string>()) => {
        const output = bundle[fileName]
        if (output?.type !== 'chunk' || seen.has(fileName)) return seen
        seen.add(fileName)
        for (const name of output.imports) loads(name, seen)
        return seen
      }
      for (const page of Object.values(bundle)) {
        if (page.type !== 'chunk') continue
        const viewer = viewers.has(page.fileName)
        if (!viewer && !page.name.startsWith('auth-')) continue
        for (const fileName of loads(page.fileName)) {
          const chunk = bundle[fileName]
          if (
            chunk.type === 'chunk' &&
            (chunk.name === 'dashboard-shared' ||
              (viewer &&
                (chunk.name === 'spa-core' ||
                  chunk.name === 'vendor-dashboard')))
          ) {
            this.error(
              `${page.name} loads ${fileName}. Keep dashboard code out of public pages in vite.config.ts.`
            )
          }
        }
      }
    },
  }
}

export default defineConfig({
  plugins: [checkTypes(), react(), reactCompiler(), checkClientChunks()],
  resolve: {
    alias: {
      '@': rootDir,
    },
  },
  build: {
    outDir: 'dist/client',
    emptyOutDir: true,
    // The server reads public/ itself, so a copy here would never be used.
    copyPublicDir: false,
    manifest: true,
    rolldownOptions: {
      experimental: {
        cache: {
          dir: 'node_modules/.cache/rolldown',
          maxAge: 7 * 24 * 60 * 60 * 1000,
          cacheKey: JSON.stringify([
            process.versions,
            process.env.NODE_ENV,
            process.env.BABEL_ENV,
            // A new file can take precedence over a previously resolved
            // import without changing either of the original files.
            globSync('{app,client,components,hooks,lib,server}/**/*', {
              cwd: rootDir,
            }).sort(),
          ]),
          buildDependencies: [
            'bun.lock',
            'package.json',
            'tsconfig.json',
            'vite.config.ts',
            'server/html/manifest.ts',
            'tailwind.config.ts',
            'postcss.config.mjs',
          ],
        },
      },
      input: {
        main: path.resolve(rootDir, 'client/main.tsx'),
        shareIsland: path.resolve(rootDir, SHARE_ISLAND_ENTRY),
      },
      // Vite's default for an app (false) drops entry exports, and share
      // pages call the island's. An entry without exports, like main, is
      // unaffected.
      preserveEntrySignatures: 'exports-only',
      output: {
        codeSplitting: {
          groups: [
            {
              name: 'vendor-react',
              test: /node_modules[\\/](?:react|react-dom|scheduler)[\\/]/,
              priority: 50,
            },
            {
              name: 'vendor-core',
              // Keep icons used only by lazy pages out of the first download.
              tags: ['$initial'],
              test: (id: string) =>
                id.includes('vite/preload-helper') ||
                /node_modules[\\/](?:next-themes|@radix-ui[\\/]react-toast|lucide-react|clsx|tailwind-merge|class-variance-authority)[\\/]/.test(
                  id
                ) ||
                /[\\/](?:components[\\/]ui[\\/]toast(?:er)?|hooks[\\/](?:use-toast|use-ocr|use-request-lifetime)|lib[\\/](?:client[\\/]request|files[\\/]urls))\.[tj]sx?$/.test(
                  id
                ),
              priority: 45,
            },
            {
              name: 'previews',
              test: sourceFiles(
                'components/file/viewer/components/loading-state.tsx',
                'components/file/viewer/components/preview-placeholder.tsx',
                'components/file/viewer/components/error-state.tsx',
                'components/file/viewer/preview-text.ts'
              ),
              priority: 44,
            },
            {
              name: 'common-controls',
              // The router and archive browser share the library contract.
              // Group it before the dialogs so sign-in can skip those.
              test: /[\\/](?:components[\\/](?:ui[\\/](?:button|alert|input)|shared[\\/]icons)\.|lib[\\/]library[\\/]contract\.|node_modules[\\/]lucide-react[\\/])/,
              minShareCount: 2,
              priority: 44,
            },
            {
              name: 'file-dialogs',
              // These also open on public shares, without the dashboard.
              test: sourceFiles(
                'components/shared/ocr-dialog.tsx',
                'components/archives/archive-utils.ts',
                'components/ui/progress.tsx'
              ),
              priority: 43,
            },
            {
              // A group includes the static imports of its roots. Match the
              // app shell here and the dashboard wrapper separately below.
              name: 'spa-core',
              test: sourceFiles(
                'client/App.tsx',
                'components/auth/passkey-sign-in.ts',
                'components/auth/security-api.ts',
                'components/shared/error-alert.tsx',
                'components/shared/form-error.tsx',
                'components/ui/badge.tsx',
                'components/ui/label.tsx',
                'components/ui/card.tsx',
                'hooks/use-sign-out.ts',
                'lib/oauth/constants.ts',
                'lib/setup/navigation.ts',
                'lib/users/account-rules.ts'
              ),
              priority: 40,
            },
            {
              name: 'code-editor',
              // Paste and text previews share the editor. Its dynamic
              // grammar imports stay separate until a language is chosen.
              test: sourceFiles(
                'components/file/viewer/components/code-grammar.ts',
                'components/file/viewer/components/code-theme.ts'
              ),
              minShareCount: 2,
              priority: 39,
            },
            {
              name: 'vendor-dashboard',
              test: /node_modules[\\/](?:@radix-ui[\\/]react-(?:dropdown-menu|popover|avatar|radio-group)|date-fns)[\\/]/,
              priority: 35,
            },
            {
              name: 'radio-group',
              // The account connection page needs this without the upload form.
              test: sourceFiles('components/ui/radio-group.tsx'),
              priority: 30,
            },
            {
              name: 'dashboard-shared',
              test: sourceFiles(
                'components/dashboard/dashboard-wrapper.tsx',
                'components/delete-files-option.tsx',
                'components/file/actions/use-file-actions.tsx',
                'components/folders/folder-picker.tsx',
                'components/ui/popover.tsx',
                'hooks/use-new-intent.ts',
                'hooks/use-remembered-expansion.ts',
                'hooks/use-saved-uses.ts',
                'lib/library/narrowing.ts'
              ),
              priority: 25,
            },
            {
              // Upload and Paste show the same options bar.
              name: 'upload-form',
              test: sourceFiles('components/upload/options-bar.tsx'),
              priority: 23,
            },
          ],
        },
      },
    },
  },
})
