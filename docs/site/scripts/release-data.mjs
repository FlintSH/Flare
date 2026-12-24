import { execFileSync } from 'node:child_process'
import { posix } from 'node:path'

const repository = 'FlintSH/Flare'
const stableTag = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/

// The handbook begins with 2.1.0; there is nothing to publish for older tags.
function hasHandbook(tag) {
  const [major, minor] = tag.slice(1).split('.').map(Number)
  return major > 2 || (major === 2 && minor >= 1)
}

export function selectReleases(latest, releases) {
  const stable = releases.filter(
    (release) =>
      !release.draft &&
      !release.prerelease &&
      stableTag.test(release.tag_name) &&
      hasHandbook(release.tag_name)
  )
  if (!stable.some((release) => release.tag_name === latest.tag_name))
    throw new Error(
      'GitHub latest release must be a published stable vX.Y.Z tag'
    )
  return stable.sort((a, b) => {
    const left = a.tag_name.slice(1).split('.').map(BigInt)
    const right = b.tag_name.slice(1).split('.').map(BigInt)
    for (let i = 0; i < 3; i++) {
      if (left[i] !== right[i]) return left[i] > right[i] ? -1 : 1
    }
    return 0
  })
}

export async function discoverReleases({ token, fetchImpl = fetch } = {}) {
  const headers = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  }
  async function request(path) {
    const response = await fetchImpl(
      `https://api.github.com/repos/${repository}/${path}`,
      { headers, signal: AbortSignal.timeout(30_000) }
    )
    if (!response.ok)
      throw new Error(`GitHub release discovery failed (${response.status})`)
    return response.json()
  }
  const latest = await request('releases/latest')
  const rolling = await request('releases/tags/rolling')
  const releases = []
  for (let page = 1; ; page++) {
    const batch = await request(`releases?per_page=100&page=${page}`)
    if (!Array.isArray(batch))
      throw new Error('Invalid GitHub releases response')
    releases.push(...batch)
    if (batch.length < 100) break
  }
  return { latest, rolling, releases: selectReleases(latest, releases) }
}

function git(repo, args) {
  return execFileSync('git', args, {
    cwd: repo,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trimEnd()
}

function readSource(repo, commit, path) {
  return execFileSync('git', ['show', `${commit}:${path}`], {
    cwd: repo,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  })
}

function titleFor(path, content) {
  const frontmatter =
    content.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)?.[1] || ''
  return (
    frontmatter.match(/^title:\s*['"]?(.+?)['"]?\s*$/m)?.[1] ||
    content.match(/^#\s+(.+)$/m)?.[1] ||
    posix.basename(path, '.md')
  )
}

function inspectSource(repo, commit) {
  const version = JSON.parse(readSource(repo, commit, 'package.json')).version
  const pages = git(repo, ['ls-tree', '-r', '--name-only', commit])
    .split('\n')
    .filter(
      (path) =>
        path.startsWith('docs/site/') &&
        path.endsWith('.md') &&
        !path.includes('/.vitepress/') &&
        !path.includes('/node_modules/')
    )
    .map((source) => ({
      path: source.slice('docs/site/'.length).replace(/\.md$/, '.html'),
      source,
      title: titleFor(source, readSource(repo, commit, source)),
    }))
  return { version, pages }
}

export function releaseSource(repo, release, { latest = false } = {}) {
  const tag = release.tag_name
  const resolve = () =>
    git(repo, ['rev-parse', '--verify', `refs/tags/${tag}^{commit}`])
  let commit
  try {
    commit = resolve()
  } catch {
    // A release published after checkout, such as the one a release commit's
    // own push run races, is listed by GitHub before the checkout has its tag.
    try {
      git(repo, [
        'fetch',
        '--no-tags',
        'origin',
        `refs/tags/${tag}:refs/tags/${tag}`,
      ])
      commit = resolve()
    } catch {
      throw new Error(
        `Missing release tag ${tag}; fetch all tags before building`
      )
    }
  }
  const { version, pages } = inspectSource(repo, commit)
  if (latest && version !== tag.slice(1))
    throw new Error(
      `${tag} package version is ${version}; refusing mislabeled docs`
    )
  return {
    tag,
    version,
    publishedAt: new Date(release.published_at).toISOString(),
    commit,
    path: `versions/${tag}/`,
    pages,
  }
}

export function rollingIdentity(release) {
  // Match the application's rolling-update contract in lib/releases.ts. The
  // publish workflow updates this marker after images ship; target_commitish
  // and the movable rolling tag can still point to a previous build.
  const markers = [
    ...(release.body || '').matchAll(
      /<!-- flare-commit-sha: ([a-f0-9]{40}) -->/gi
    ),
  ]
  if (markers.length !== 1)
    throw new Error(
      'Published rolling release must identify one immutable commit in its flare-commit-sha marker'
    )
  return {
    commit: markers[0][1].toLowerCase(),
    updatedAt: new Date(release.updated_at).toISOString(),
  }
}

export function rollingSource(repo, release) {
  const { commit, updatedAt } = rollingIdentity(release)
  try {
    git(repo, ['cat-file', '-e', `${commit}^{commit}`])
  } catch {
    // Fetch the published immutable object without moving a local rolling tag.
    git(repo, ['fetch', '--no-tags', 'origin', commit])
  }
  return {
    path: 'rolling/',
    commit,
    updatedAt,
    ...inspectSource(repo, commit),
  }
}

export function releaseBuildInfo(release, latest, renderer, builtAt) {
  return {
    version: release.version,
    commit: release.commit,
    shortCommit: release.commit.slice(0, 8),
    dirty: false,
    builtAt,
    ...(release.tag
      ? {
          release: {
            tag: release.tag,
            publishedAt: release.publishedAt,
            latest: release.tag === latest,
          },
        }
      : { channel: 'rolling', rolling: { updatedAt: release.updatedAt } }),
    renderer: { commit: renderer.commit, dirty: renderer.dirty },
  }
}

/**
 * Archived pages use parts the shared stylesheet no longer covers, such as an
 * older homepage. Add the release's own rules for classes missing from it.
 */
export function withReleaseStyles(shared, original) {
  const classes = (css) => css.match(/\.[a-z][\w-]*/gi) || []
  const known = new Set(classes(shared))
  const own = original
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/([^{}]+)\{[^{}]*\}/g, (rule, selector) =>
      classes(selector).some((name) => !known.has(name)) ? rule : ''
    )
  return shared + own
}
