import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import test from 'node:test'
import {
  discoverReleases,
  releaseBuildInfo,
  releaseSource,
  rollingIdentity,
  rollingSource,
  selectReleases,
  withReleaseStyles,
} from './release-data.mjs'

const publishedAt = '2026-09-20T09:30:00Z'
const release = (tag, overrides = {}) => ({
  tag_name: tag,
  draft: false,
  prerelease: false,
  published_at: publishedAt,
  ...overrides,
})
const rollingRelease = (commit, overrides = {}) =>
  release('rolling', {
    prerelease: true,
    updated_at: '2026-09-26T12:37:00Z',
    body: `<!-- flare-commit-sha: ${commit} -->`,
    target_commitish: commit,
    ...overrides,
  })

test('selects only published stable tags since the first handbook', () => {
  const latest = release('v2.10.0')
  const selected = selectReleases(latest, [
    release('development'),
    release('rolling'),
    release('v02.9.0'),
    release('v2.11.0-rc.1'),
    release('v9.0.0', { prerelease: true }),
    release('v8.0.0', { draft: true }),
    release('v1.7.6'),
    release('v2.0.0'),
    release('v2.1.0'),
    release('v2.9.0'),
    latest,
  ])
  assert.deepEqual(
    selected.map((entry) => entry.tag_name),
    ['v2.10.0', 'v2.9.0', 'v2.1.0']
  )
  assert.throws(() => selectReleases(release('rolling'), selected), /latest/)
  assert.throws(() => selectReleases(release('v3.0.0'), selected), /latest/)
})

test('discovers all paginated GitHub releases without fetching docs from main', async () => {
  const requests = []
  const latest = release('v2.2.0')
  const rolling = rollingRelease('a'.repeat(40))
  const result = await discoverReleases({
    token: 'fixture-token',
    fetchImpl: async (url, options) => {
      requests.push(url)
      assert.equal(options.headers.Authorization, 'Bearer fixture-token')
      return {
        ok: true,
        json: async () =>
          url.endsWith('/latest')
            ? latest
            : url.endsWith('/tags/rolling')
              ? rolling
              : url.endsWith('page=1')
                ? [
                    latest,
                    rolling,
                    ...Array.from({ length: 98 }, (_, i) =>
                      release(`rolling-${i}`)
                    ),
                  ]
                : [release('v2.1.0')],
      }
    },
  })
  assert.equal(requests.length, 4)
  assert.match(requests[3], /page=2$/)
  assert.equal(result.latest.tag_name, 'v2.2.0')
  assert.equal(result.releases.length, 2)
  assert.equal(result.rolling, rolling)
  assert.equal(
    result.releases.some((item) => item.tag_name === 'rolling'),
    false
  )
  await assert.rejects(
    discoverReleases({ fetchImpl: async () => ({ ok: false, status: 403 }) }),
    /failed \(403\)/
  )
})

test('rolling identity uses the published marker even if target_commitish is stale', () => {
  const commit = 'a'.repeat(40)
  const identity = rollingIdentity(
    rollingRelease(commit, {
      target_commitish: 'b'.repeat(40),
    })
  )
  assert.equal(identity.commit, commit)
  assert.equal(identity.updatedAt, '2026-09-26T12:37:00.000Z')
  for (const body of [
    '',
    '<!-- flare-commit-sha: main -->',
    '<!-- flare-commit-sha: abcdef0 -->',
    `<!-- flare-commit-sha: ${commit} -->\n<!-- flare-commit-sha: ${commit} -->`,
  ])
    assert.throws(
      () => rollingIdentity(rollingRelease(commit, { body })),
      /one immutable commit/
    )
})

async function fixture(t) {
  const repo = await mkdtemp(resolve(tmpdir(), 'flare-release-fixture-'))
  t.after(() => rm(repo, { recursive: true, force: true }))
  const git = (...args) =>
    execFileSync('git', args, {
      cwd: repo,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim()
  git('init')
  git('config', 'user.name', 'Documentation fixture')
  git('config', 'user.email', 'fixture@example.test')
  async function write(path, text) {
    await mkdir(resolve(repo, path, '..'), { recursive: true })
    await writeFile(resolve(repo, path), text)
  }
  async function commit(tag, version, paths) {
    await write('package.json', JSON.stringify({ version }))
    for (const [path, content] of Object.entries(paths))
      await write(path, content)
    git('add', '.')
    git('commit', '-m', tag)
    git('tag', tag)
    return git('rev-parse', 'HEAD')
  }
  return { repo, write, commit, git }
}

test('reads tagged pages and publication dates, not the working copy', async (t) => {
  const { repo, commit, write } = await fixture(t)
  const revision = await commit('v2.1.0', '2.1.0', {
    'README.md': '# Repository overview\n',
    'docs/setup.md': '# Engineering note\n',
    'docs/site/.vitepress/config.mjs': 'export default {}\n',
    'docs/site/index.md': '# Handbook\n',
  })
  await write('docs/site/index.md', '# Unreleased changes must not appear\n')
  assert.deepEqual(releaseSource(repo, release('v2.1.0')), {
    tag: 'v2.1.0',
    version: '2.1.0',
    publishedAt: '2026-09-20T09:30:00.000Z',
    commit: revision,
    path: 'versions/v2.1.0/',
    pages: [
      { path: 'index.html', source: 'docs/site/index.md', title: 'Handbook' },
    ],
  })
})

test('rolling source ignores stale local tags, later commits and working changes', async (t) => {
  const { repo, commit, write, git } = await fixture(t)
  const stale = await commit('rolling', '1.4.2', {
    'README.md': '# Old rolling\n',
  })
  const published = await commit('v2.1.0', '2.1.0', {
    'docs/site/.vitepress/config.mjs': 'export default {}\n',
    'docs/site/index.md': '# Published rolling handbook\n',
  })
  const current = await commit('development', '2.2.0', {
    'docs/site/index.md': '# Later unpublished handbook\n',
    'docs/site/later.md': '# Later unreleased feature\n',
  })
  await write('docs/site/index.md', '# Dirty working copy\n')
  const metadata = rollingSource(
    repo,
    rollingRelease(published, { target_commitish: stale })
  )
  assert.equal(metadata.commit, published)
  assert.equal(metadata.path, 'rolling/')
  assert.equal(metadata.version, '2.1.0')
  assert.deepEqual(metadata.pages, [
    {
      path: 'index.html',
      source: 'docs/site/index.md',
      title: 'Published rolling handbook',
    },
  ])
  assert.equal(git('rev-parse', 'rolling'), stale)
  assert.equal(git('rev-parse', 'HEAD'), current)
  assert.equal(
    await readFile(resolve(repo, 'docs/site/index.md'), 'utf8'),
    '# Dirty working copy\n'
  )
  const info = releaseBuildInfo(
    metadata,
    'v2.1.0',
    { commit: current, dirty: true },
    '2026-10-04T00:00:00Z'
  )
  assert.equal(info.channel, 'rolling')
  assert.equal(info.dirty, false)
  assert.equal(info.commit, published)
  assert.equal(info.version, '2.1.0')
  assert.equal(info.release, undefined)
  assert.equal(info.rolling.updatedAt, metadata.updatedAt)
  assert.deepEqual(info.renderer, { commit: current, dirty: true })
})

test('missing rolling commit is fetched exactly without moving the local rolling tag', async (t) => {
  const { repo, commit } = await fixture(t)
  const stale = await commit('rolling', '1.4.2', {
    'README.md': '# Old rolling\n',
  })
  const clone = await mkdtemp(resolve(tmpdir(), 'flare-rolling-clone-'))
  t.after(() => rm(clone, { recursive: true, force: true }))
  execFileSync(
    'git',
    ['clone', '--no-local', '--branch', 'rolling', repo, clone],
    { stdio: 'pipe' }
  )
  const published = await commit('v2.1.0', '2.1.0', {
    'docs/site/.vitepress/config.mjs': 'export default {}\n',
    'docs/site/index.md': '# Newly published handbook\n',
  })
  const localGit = (...args) =>
    execFileSync('git', args, {
      cwd: clone,
      encoding: 'utf8',
      stdio: 'pipe',
    }).trim()
  assert.throws(() => localGit('cat-file', '-e', `${published}^{commit}`))
  const metadata = rollingSource(clone, rollingRelease(published))
  assert.equal(metadata.commit, published)
  assert.equal(localGit('rev-parse', 'rolling'), stale)
  assert.equal(localGit('rev-parse', 'HEAD'), stale)
  assert.equal(localGit('tag', '--list'), 'rolling')
})

test('a release tag published after checkout is fetched before reading it', async (t) => {
  const { repo, commit } = await fixture(t)
  await commit('v1.0.0', '1.0.0', { 'README.md': '# First\n' })
  const clone = await mkdtemp(resolve(tmpdir(), 'flare-release-clone-'))
  t.after(() => rm(clone, { recursive: true, force: true }))
  execFileSync('git', ['clone', '--no-local', repo, clone], { stdio: 'pipe' })
  const published = await commit('v1.1.0', '1.1.0', {
    'README.md': '# Released after checkout\n',
  })
  const metadata = releaseSource(clone, release('v1.1.0'), {
    latest: true,
  })
  assert.equal(metadata.commit, published)
  assert.throws(
    () => releaseSource(clone, release('v7.0.0')),
    /Missing release tag/
  )
})

test('preserves historical package mismatches but refuses them for latest stable', async (t) => {
  const { repo, commit } = await fixture(t)
  await commit('v1.0.0', '0.9.9', { 'README.md': '# Wrong version\n' })
  const metadata = releaseSource(repo, release('v1.0.0'))
  assert.equal(metadata.tag, 'v1.0.0')
  assert.equal(metadata.version, '0.9.9')
  assert.throws(
    () => releaseSource(repo, release('v1.0.0'), { latest: true }),
    /refusing mislabeled docs/
  )
})

test('records clean source provenance separately from dirty renderer provenance', () => {
  const source = {
    tag: 'v2.1.0',
    version: '2.1.0',
    commit: 'a'.repeat(40),
    publishedAt,
  }
  const info = releaseBuildInfo(
    source,
    'v2.1.0',
    { commit: 'b'.repeat(40), dirty: true },
    '2026-10-01T00:00:00Z'
  )
  assert.equal(info.dirty, false)
  assert.equal(info.commit, source.commit)
  assert.deepEqual(info.renderer, { commit: 'b'.repeat(40), dirty: true })
  assert.equal(info.release.latest, true)
  assert.equal(info.release.publishedAt, publishedAt)
  assert.equal(info.builtAt, '2026-10-01T00:00:00Z')
})

test('archives keep their own rules for classes the shared stylesheet dropped', () => {
  const shared =
    '.button { color: red; }\n@media print { .button { top: 0; } }\n'
  const original = `/* Old .home-hero { } */
.button { color: blue; }
.home-hero { margin: 0; }
.button, .path-card { gap: 1px; }
@media (max-width: 850px) {
  .button { gap: 2px; }
  .home-hero { gap: 3px; }
}
`
  const styles = withReleaseStyles(shared, original)
  assert.ok(styles.startsWith(shared))
  assert.equal(
    styles.slice(shared.length).replace(/\s+/g, ' ').trim(),
    '.home-hero { margin: 0; } .button, .path-card { gap: 1px; } @media (max-width: 850px) { .home-hero { gap: 3px; } }'
  )
})
