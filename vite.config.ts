import babel from '@rolldown/plugin-babel'
import react, { reactCompilerPreset } from '@vitejs/plugin-react'
import path from 'node:path'
import { type Plugin, defineConfig } from 'vite'

import {
  SHARE_ISLAND_ENTRY,
  SHARE_ISLAND_EXPORTS,
} from './server/html/manifest'

const rootDir = import.meta.dirname

/**
 * Share pages import the island's entry on demand and call its exports, so
 * the build fails when the built entry no longer exports one of them.
 */
function requireShareIslandExports(): Plugin {
  const entryId = path.resolve(rootDir, SHARE_ISLAND_ENTRY)
  return {
    name: 'flare:share-island-exports',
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
    },
  }
}

/**
 * One small module in the wrong chunk makes sign-in, sign-up and password
 * pages download the dashboard's code, so the build fails when one would.
 */
function keepDashboardOutOfAuthPages(): Plugin {
  return {
    name: 'flare:auth-pages',
    apply: 'build',
    generateBundle(_options, bundle) {
      const loads = (fileName: string, seen = new Set<string>()) => {
        const output = bundle[fileName]
        if (output?.type !== 'chunk' || seen.has(fileName)) return seen
        seen.add(fileName)
        for (const name of output.imports) loads(name, seen)
        return seen
      }
      for (const page of Object.values(bundle)) {
        if (page.type !== 'chunk' || !page.name.startsWith('auth-')) continue
        for (const fileName of loads(page.fileName)) {
          const chunk = bundle[fileName]
          if (chunk.type === 'chunk' && chunk.name === 'dashboard-shared') {
            this.error(
              `${page.name} loads ${fileName}. Move what it needs from the dashboard-shared group to spa-core in vite.config.ts.`
            )
          }
        }
      }
    },
  }
}

export default defineConfig({
  plugins: [
    react(),
    babel({ presets: [reactCompilerPreset()] }),
    requireShareIslandExports(),
    keepDashboardOutOfAuthPages(),
  ],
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
              test: (id: string) =>
                id.includes('vite/preload-helper') ||
                /node_modules[\\/](?:next-themes|@radix-ui[\\/]react-toast|lucide-react|clsx|tailwind-merge|class-variance-authority)[\\/]/.test(
                  id
                ) ||
                /[\\/](?:components[\\/](?:ui[\\/]toast(?:er)?|file[\\/]viewer[\\/]components[\\/]loading-state)|hooks[\\/](?:use-toast|use-ocr|use-request-lifetime)|lib[\\/](?:client[\\/]request|files[\\/]urls))\.[tj]sx?$/.test(
                  id
                ),
              priority: 45,
            },
            {
              name: 'spa-core',
              test: (id: string) =>
                /node_modules[\\/](?:@tanstack[\\/]react-query|@radix-ui[\\/](?:react-slot|react-label|react-avatar))[\\/]/.test(
                  id
                ) ||
                (!id.includes('node_modules') &&
                  !/\.css(?:\?|$)/.test(id) &&
                  /[\\/](?:client[\\/]chunk-recovery|components[\\/](?:ui[\\/](?:button|input|label|alert|skeleton|card|avatar|badge)|shared[\\/](?:icons|public-classes)|providers[\\/]appearance-context|dashboard[\\/]navigation|auth[\\/](?:passkey-sign-in|security-api))|hooks[\\/](?:use-account-query|use-sign-out)|lib[\\/](?:oauth[\\/]constants|library[\\/]timeline-memory|files[\\/](?:file-kind|expiry-notice)|customization[\\/](?:defaults|sharing)|auth[\\/](?:client|sign-in|security[\\/]policy)|router[\\/]|permissions[\\/](?:catalog|actions)|setup[\\/]navigation|navigation[\\/]|middleware[\\/]constants))/.test(
                    id
                  )),
              priority: 40,
            },
            {
              name: 'vendor-dashboard',
              test: (id: string) =>
                !/\.css(?:\?|$)/.test(id) &&
                /node_modules[\\/](?:@radix-ui|@floating-ui|react-remove-scroll|use-sidecar|use-callback-ref|react-style-singleton|get-nonce|detect-node-es|@tanstack[\\/]react-virtual|date-fns)[\\/]/.test(
                  id
                ),
              priority: 35,
            },
            {
              name: 'dashboard-shared',
              test: (id: string) =>
                !id.includes('node_modules') &&
                !/\.css(?:\?|$)/.test(id) &&
                /[\\/](?:components[\\/](?:delete-files-option|ui[\\/](?:dialog|select|popover|dropdown-menu|tabs|alert-dialog|badge|textarea|progress|table|sheet)|file[\\/](?:actions|sheet[\\/]file-sheet-code)|folders[\\/](?:folder-picker|folder-browser)|tags[\\/]tag-picker|archives[\\/]archive-utils|upload[\\/](?:tray-display\.|upload-filename\.|use-lazy-preview)|intake|dashboard[\\/]file-card[\\/]actions|find[\\/]find-host|shared[\\/](?:image|intent-link|move-along-row))|hooks[\\/](?:use-match-count|use-saved-uses|use-new-intent|use-remembered-expansion|use-folders|use-tags|use-library-list|use-permissions|use-sign-out)|lib[\\/](?:library|folders|tags|uploads|client[\\/](?:clipboard|give|paste-claim|file-sheet|handoff|upload-settings|profile)|files[\\/]detect-language|oauth[\\/]constants))/.test(
                  id
                ),
              minShareCount: 2,
              priority: 25,
            },
          ],
        },
      },
    },
  },
})
