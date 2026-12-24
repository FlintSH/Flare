import { execFileSync, spawn } from 'node:child_process'
import {
  access,
  copyFile,
  cp,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { availableParallelism, tmpdir } from 'node:os'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { getBuildInfo } from './build-info.mjs'
import { prepareAppearance } from './appearance-assets.mjs'
import { productNavigation, withProductHome } from './product-home.mjs'
import {
  discoverReleases,
  releaseBuildInfo,
  releaseSource,
  rollingBuildInfo,
  rollingSource,
  selectReleases,
} from './release-data.mjs'
import { prepareLegacy } from './release-render.mjs'
import {
  recoverDirectoryPublication,
  replaceDirectory,
} from './release-publish.mjs'

const site = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const repo = resolve(site, '../..')
const output = resolve(site, '.vitepress/releases')
const base = process.env.DOCS_BASE || '/'
if (!base.startsWith('/') || !base.endsWith('/') || /[?#\\]/.test(base))
  throw new Error('DOCS_BASE must be a URL path beginning and ending with /')
// How many releases build at once: one per core unless DOCS_BUILD_CONCURRENCY
// says otherwise. Each build is mostly a single thread of work.
const concurrency = Number(
  process.env.DOCS_BUILD_CONCURRENCY || availableParallelism()
)
if (!Number.isInteger(concurrency) || concurrency < 1)
  throw new Error('DOCS_BUILD_CONCURRENCY must be a whole number of 1 or more')
const args = process.argv.slice(2)
if (args.length && (args.length !== 2 || args[0] !== '--manifest'))
  throw new Error(
    'Usage: node scripts/build-releases.mjs [--manifest fixture.json]'
  )
await recoverDirectoryPublication(output)

function token() {
  if (process.env.GH_TOKEN || process.env.GITHUB_TOKEN)
    return process.env.GH_TOKEN || process.env.GITHUB_TOKEN
  try {
    return execFileSync('gh', ['auth', 'token'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
  } catch {
    return undefined
  }
}

// Releases build side by side, so each one's output is kept in `log` and
// printed together when that release finishes.
function run(command, arguments_, cwd, env = {}, log) {
  return new Promise((accept, reject) => {
    const child = spawn(command, arguments_, {
      cwd,
      env: { ...process.env, ...env },
      stdio: log ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    })
    if (log)
      for (const stream of [child.stdout, child.stderr])
        stream.on('data', (chunk) => log.push(chunk))
    child.on('error', reject)
    child.on('exit', (code, signal) => {
      if (code === 0) accept()
      else reject(new Error(`${command} failed (${signal || code})`))
    })
  })
}

async function exists(path) {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

async function copy(source, target) {
  await mkdir(dirname(target), { recursive: true })
  await copyFile(source, target)
}

async function overlayChrome(target, legacy) {
  const stylesheet = resolve(target, '.vitepress/theme/style.css')
  const original = legacy ? '' : await readFile(stylesheet, 'utf8')
  for (const name of [
    'BuildStamp.vue',
    'VersionHistory.vue',
    'version-diff.mjs',
    'ProjectCredit.vue',
    ...(legacy ? ['Screenshot.vue'] : []),
  ]) {
    await copy(
      resolve(site, '.vitepress/theme/components', name),
      resolve(target, '.vitepress/theme/components', name)
    )
  }
  // Presentation follows the publishing revision; the release's guides and
  // interactive content remain at their original source revision.
  for (const name of ['style.css', 'Layout.vue']) {
    await copy(
      resolve(site, '.vitepress/theme', name),
      resolve(target, '.vitepress/theme', name)
    )
  }
  // Archived pages use parts the shared stylesheet no longer covers, such as an
  // older homepage. Add the release's own rules for classes missing from it.
  const classes = (css) => css.match(/\.[a-z][\w-]*/gi) || []
  const shared = await readFile(stylesheet, 'utf8')
  const known = new Set(classes(shared))
  const own = original
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/([^{}]+)\{[^{}]*\}/g, (rule, selector) =>
      classes(selector).some((name) => !known.has(name)) ? rule : ''
    )
  await writeFile(stylesheet, shared + own)
  await copy(resolve(site, 'versions.md'), resolve(target, 'versions.md'))
  for (const screenshot of [
    'handbook/docs-versions.webp',
    'handbook/docs-rolling.webp',
  ]) {
    const image = resolve(repo, 'docs/images', screenshot)
    if (await exists(image)) {
      await copy(image, resolve(target, '../images', screenshot))
      // Legacy archives have no asset preparation pipeline of their own.
      if (legacy)
        await copy(image, resolve(target, 'public/screenshots', screenshot))
    }
  }
  if (legacy) {
    await writeFile(
      resolve(target, '.vitepress/theme/index.js'),
      `import DefaultTheme from 'vitepress/theme'\nimport Layout from './Layout.vue'\nimport VersionHistory from './components/VersionHistory.vue'\nimport Screenshot from './components/Screenshot.vue'\nimport './style.css'\nexport default { extends: DefaultTheme, Layout, enhanceApp({ app }) { app.component('VersionHistory', VersionHistory); app.component('Screenshot', Screenshot) } }\n`
    )
  } else {
    const indexPath = resolve(target, '.vitepress/theme/index.js')
    const original = await readFile(indexPath, 'utf8')
    await writeFile(
      resolve(target, '.vitepress/theme/release-theme.js'),
      original
    )
    await writeFile(
      indexPath,
      `import historical from './release-theme.js'\nimport VersionHistory from './components/VersionHistory.vue'\nexport default { ...historical, enhanceApp(context) { historical.enhanceApp?.(context); context.app.component('VersionHistory', VersionHistory) } }\n`
    )
  }
}

async function configure(
  target,
  release,
  manifest,
  info,
  releaseBase,
  legacy,
  productHome = false
) {
  const rolling = info.channel === 'rolling'
  const replacedMeta = [
    'flare:version',
    'flare:commit',
    'theme-color',
    ...(rolling ? ['robots'] : []),
  ]
  const historical = legacy ? '{}' : 'historical'
  const sidebar = legacy
    ? `[{ text: 'Original release documentation', items: ${JSON.stringify(release.pages.map((page) => ({ text: page.title, link: `/${page.path}` })))} }]`
    : '(historical.themeConfig?.sidebar || [])'
  await writeFile(
    resolve(target, '.vitepress/config.mjs'),
    `${legacy ? '' : "import historical from './release-config.mjs'\n"}const source = ${historical}\nexport default {
  ...source,
  title: 'Flare Docs',
  titleTemplate: ${JSON.stringify(`:title | ${rolling ? 'Rolling (unreleased)' : release.tag} | Flare Docs`)},
  description: 'Versioned Flare documentation from published releases.',
  lang: 'en-US', base: ${JSON.stringify(releaseBase)},
  appearance: source.appearance || 'dark',
  lastUpdated: false,
  outDir: ${JSON.stringify(resolve(target, '.vitepress/dist'))},
  head: [...(source.head || []).filter(([tag, attrs]) => !(tag === 'meta' && ${JSON.stringify(replacedMeta)}.includes(attrs?.name)) && !(tag === 'link' && (attrs?.rel === 'icon' || attrs?.href?.endsWith('flare-theme.css') || attrs?.as === 'font'))),
    ${rolling ? "['meta', { name: 'robots', content: 'noindex,follow' }]," : ''}
    ['link', { rel: 'icon', type: 'image/svg+xml', href: ${JSON.stringify(`${releaseBase}icon.svg`)} }],
    ['link', { rel: 'stylesheet', href: ${JSON.stringify(`${releaseBase}flare-theme.css`)} }],
    ['link', { rel: 'preload', as: 'font', type: 'font/ttf', crossorigin: '', href: ${JSON.stringify(`${releaseBase}fonts/Inter-VariableFont_opsz_wght.ttf`)} }],
    ['meta', { name: 'theme-color', content: '#010610' }],
    ['meta', { name: 'flare:version', content: ${JSON.stringify(info.version)} }],
    ['meta', { name: 'flare:commit', content: ${JSON.stringify(info.commit)} }]],
  markdown: { ...(source.markdown || {}), theme: { light: 'github-light-high-contrast', dark: 'github-dark-high-contrast' } },
  vite: { ...(source.vite || {}), css: { postcss: { plugins: [] } } },
  ${legacy ? 'vue: { template: { transformAssetUrls: false } },' : ''}
  themeConfig: {
    ...(source.themeConfig || {}),
    siteTitle: 'Flare', logo: '/icon.svg',
    buildInfo: ${JSON.stringify(info)},
    docsVersions: ${JSON.stringify(manifest)},
    docsRoot: ${JSON.stringify(base)},
    nav: ${productHome ? JSON.stringify(productNavigation) : "[...(source.themeConfig?.nav || []).filter(item => item.link !== '/versions'), { text: 'Versions', link: '/versions' }]"},
    sidebar: ${sidebar},
    search: { provider: 'local', options: { detailedView: true } },
    editLink: undefined,
  }
}\n`
  )
  await mkdir(resolve(target, 'public'), { recursive: true })
  await writeFile(
    resolve(target, 'public/build-info.json'),
    JSON.stringify(info, null, 2) + '\n'
  )
  await writeFile(
    resolve(target, 'public/docs-versions.json'),
    JSON.stringify(manifest, null, 2) + '\n'
  )
}

const discovered = args.length
  ? JSON.parse(await readFile(resolve(args[1]), 'utf8'))
  : await discoverReleases({ token: token() })
const selected = selectReleases(discovered.latest, discovered.releases)
const sources = selected.map((release) =>
  releaseSource(repo, release, {
    latest: release.tag_name === discovered.latest.tag_name,
  })
)
const rolling = rollingSource(repo, discovered.rolling)
const manifest = {
  schemaVersion: 1,
  latest: discovered.latest.tag_name,
  releases: sources.map(({ metadata }) => metadata),
  rolling,
}
const renderer = getBuildInfo()
const builtAt = new Date().toISOString()
const temporary = await mkdtemp(resolve(tmpdir(), 'flare-docs-releases-'))
const assembled = resolve(temporary, 'output')
await mkdir(assembled)
try {
  // Build the stable root first; version directories are added afterward.
  const ordered = [...sources].sort(
    (a, b) =>
      Number(b.metadata.tag === manifest.latest) -
      Number(a.metadata.tag === manifest.latest)
  )
  ordered.push({ metadata: rolling, channel: 'rolling' })
  // Builds one release in its own directory and returns where each of its
  // sites was left, so several can run at once without sharing any state.
  async function buildRelease({ metadata: release, channel = 'stable' }, log) {
    const label = channel === 'rolling' ? 'rolling' : release.tag
    log.push(
      `Building ${label} (${release.kind}, ${release.publishedAt || release.updatedAt})\n`
    )
    const archive = resolve(temporary, label)
    const target = resolve(archive, 'docs/site')
    const legacy = release.kind === 'legacy'
    await mkdir(target, { recursive: true })
    if (!legacy) {
      const tar = resolve(temporary, `${label}.tar`)
      await run('git', ['archive', '-o', tar, release.commit], repo, {}, log)
      await run('tar', ['-xf', tar, '-C', archive], repo, {}, log)
      await rm(tar)
      await rename(
        resolve(target, '.vitepress/config.mjs'),
        resolve(target, '.vitepress/release-config.mjs')
      )
    }
    await symlink(
      resolve(site, 'node_modules'),
      resolve(target, 'node_modules')
    )
    await overlayChrome(target, legacy)
    if (legacy) {
      await copy(
        resolve(repo, 'public/icon.svg'),
        resolve(target, 'public/icon.svg')
      )
    } else {
      await run(
        process.execPath,
        [resolve(target, 'scripts/prepare-assets.mjs')],
        target,
        {},
        log
      )
    }
    await prepareAppearance(target, repo)
    const info =
      channel === 'rolling'
        ? rollingBuildInfo(release, renderer, builtAt)
        : releaseBuildInfo(release, manifest.latest, renderer, builtAt)
    const destinations =
      release.tag === manifest.latest
        ? [
            { path: '', base },
            { path: release.path, base: `${base}${release.path}` },
          ]
        : [{ path: release.path, base: `${base}${release.path}` }]
    const sites = []
    for (const [index, destination] of destinations.entries()) {
      const productHome = destination.path === '' && !legacy
      if (legacy)
        await prepareLegacy({
          repo,
          site: target,
          release,
          base: destination.base,
        })
      await configure(
        target,
        release,
        manifest,
        info,
        destination.base,
        legacy,
        productHome
      )
      const build = () =>
        run(
          process.execPath,
          [
            resolve(site, 'node_modules/vitepress/bin/vitepress.js'),
            'build',
            target,
          ],
          target,
          { DOCS_BASE: destination.base },
          log
        )
      if (productHome) await withProductHome({ site, target, repo }, build)
      else await build()
      const built = resolve(temporary, 'built', `${label}-${index}`)
      await mkdir(dirname(built), { recursive: true })
      await rename(resolve(target, '.vitepress/dist'), built)
      sites.push({ path: destination.path, built })
    }
    await rm(archive, { recursive: true, force: true })
    return sites
  }

  // A release with its own handbook takes several times longer than a legacy
  // one, so those start first and the short builds fill in around them.
  const queue = [...ordered.keys()].sort(
    (a, b) =>
      Number(ordered[a].metadata.kind === 'legacy') -
        Number(ordered[b].metadata.kind === 'legacy') || a - b
  )
  const built = []
  const failures = []
  await Promise.all(
    Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
      while (queue.length && !failures.length) {
        const index = queue.shift()
        const log = []
        try {
          built[index] = await buildRelease(ordered[index], log)
        } catch (error) {
          failures.push(error)
        }
        process.stdout.write(
          Buffer.concat(log.map((part) => Buffer.from(part)))
        )
      }
    })
  )
  if (failures.length) throw failures[0]
  // Assemble in the original order: the stable root, then each version.
  for (const sites of built)
    for (const { path, built: source } of sites)
      await cp(source, resolve(assembled, path), { recursive: true })
  await mkdir(resolve(assembled, 'history'))
  for (const { metadata, snapshot } of sources)
    await writeFile(
      resolve(assembled, 'history', `${metadata.tag}.json`),
      JSON.stringify(snapshot) + '\n'
    )
  await run(
    process.execPath,
    [resolve(site, 'scripts/check-build.mjs')],
    site,
    {
      DOCS_BASE: base,
      DOCS_DIST: assembled,
    }
  )
  await replaceDirectory(assembled, output)
  console.log(
    `Published build ready: ${output} (${sources.length} stable releases, stable ${manifest.latest}, rolling ${rolling.commit.slice(0, 8)})`
  )
} finally {
  await rm(temporary, { recursive: true, force: true })
}
