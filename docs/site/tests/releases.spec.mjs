import { execFileSync } from 'node:child_process'
import { expect, test } from '@playwright/test'
import axe from 'axe-core'
import { readFile } from 'node:fs/promises'

async function json(request, path) {
  const response = await request.get(`./${path}`)
  expect(response.ok(), path).toBe(true)
  return response.json()
}

async function releaseData(request) {
  const manifest = await json(request, 'docs-versions.json')
  expect(manifest.releases.length).toBeGreaterThan(1)
  const latest = manifest.releases.find(
    (release) => release.tag === manifest.latest
  )
  expect(latest).toBeTruthy()
  return { manifest, latest, oldest: manifest.releases.at(-1) }
}

function rollingGuide(rolling) {
  return (
    rolling.pages.find(
      (entry) =>
        entry.path.startsWith('guide/') && entry.path !== 'guide/index.html'
    ) || rolling.pages.find((entry) => entry.path !== 'index.html')
  )
}

async function expectRollingNotice(page, rolling, baseURL) {
  const notice = page.getByRole('note', {
    name: 'Rolling documentation',
    exact: true,
  })
  await expect(notice).toBeVisible()
  await expect(notice).toContainText('Rolling preview · Unreleased')
  await expect(notice).toContainText(
    'These docs describe a rolling build, not a stable release.'
  )
  await expect(
    notice.getByRole('link', { name: 'Read stable docs', exact: true })
  ).toHaveAttribute('href', resolveSitePath(baseURL, './guide/index.html'))
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute(
    'content',
    /noindex,\s*follow/
  )
  await expect(page.locator('meta[name="flare:commit"]')).toHaveAttribute(
    'content',
    rolling.commit
  )
  const stamp = page.getByLabel('Documentation version and source revision')
  await expect(stamp).toContainText('Flare rolling')
  await expect(stamp).toContainText(`v${rolling.version}`)
  await expect(stamp).toContainText('Updated')
  await expect(stamp.locator('time')).toHaveAttribute(
    'datetime',
    rolling.updatedAt
  )
  await expect(stamp.locator('time')).toHaveText(rolling.updatedAt.slice(0, 10))
  await expect(
    stamp.getByRole('link', { name: rolling.commit.slice(0, 8), exact: true })
  ).toHaveAttribute(
    'href',
    `https://github.com/FlintSH/Flare/commit/${rolling.commit}`
  )
  await expect(stamp).not.toContainText('Latest stable')
  await expect(stamp).not.toContainText('Development preview')
}

function source(commit, path) {
  return execFileSync('git', ['show', `${commit}:${path}`], {
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  })
}

function resolveSitePath(baseURL, path) {
  return new URL(path, baseURL).pathname
}

async function expectA11y(page) {
  await page.addScriptTag({ content: axe.source })
  const violations = await page.evaluate(async () => {
    const result = await window.axe.run(document, {
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa'] },
    })
    return result.violations.map((item) => ({
      rule: item.id,
      nodes: item.nodes.map((node) => node.target),
    }))
  })
  expect(violations).toEqual([])
}

test('product root links to stable documentation and preserves archive content', async ({
  page,
  request,
}) => {
  const { latest } = await releaseData(request)
  const build = await json(request, 'build-info.json')
  const taggedCommit = execFileSync(
    'git',
    ['rev-parse', `refs/tags/${latest.tag}^{commit}`],
    { encoding: 'utf8' }
  ).trim()
  expect(build.commit).toBe(taggedCommit)
  expect(build.version).toBe(
    JSON.parse(source(taggedCommit, 'package.json')).version
  )
  expect(build.dirty).toBe(false)
  expect(build.release).toEqual({
    tag: latest.tag,
    publishedAt: latest.publishedAt,
    latest: true,
  })
  expect(build.renderer).toHaveProperty('commit')
  expect(Number.isNaN(Date.parse(build.builtAt))).toBe(false)
  await page.goto('./')
  await expect(page.locator('.product-home')).toBeVisible()
  await expect(
    page.getByRole('link', { name: 'Get Flare', exact: true }).first()
  ).toBeVisible()
  await page
    .getByRole('link', { name: 'Read the docs', exact: true })
    .first()
    .click()
  await expect(page).toHaveURL(/guide\/(?:index\.html)?$/)
  await expect(page.locator('.product-home')).toHaveCount(0)
  await page.goto('./')
  const stamp = page.getByLabel('Documentation version and source revision')
  await expect(stamp).toContainText(`Flare ${latest.tag}`)
  await expect(stamp).toContainText('Latest stable')
  await expect(stamp.locator('time')).toHaveAttribute(
    'datetime',
    latest.publishedAt
  )
  await expect(page.locator('meta[name="flare:commit"]')).toHaveAttribute(
    'content',
    taggedCommit
  )
  await expect(
    stamp.getByRole('link', { name: build.shortCommit })
  ).toHaveAttribute(
    'href',
    `https://github.com/FlintSH/Flare/commit/${taggedCommit}`
  )
})

test('every release has a dated archive with all of its pages', async ({
  page,
  request,
}) => {
  const { manifest } = await releaseData(request)
  for (const release of manifest.releases) {
    const build = await json(request, `${release.path}build-info.json`)
    expect(build.commit, release.tag).toBe(release.commit)
    expect(build.version, release.tag).toBe(release.version)
    expect(build.release.publishedAt, release.tag).toBe(release.publishedAt)
    expect(build.dirty, release.tag).toBe(false)
    for (const entry of release.pages) {
      const response = await request.get(`./${release.path}${entry.path}`)
      expect(response.status(), `${release.tag}:${entry.path}`).toBe(200)
      expect(await response.text(), `${release.tag}:${entry.path}`).toContain(
        release.commit
      )
    }
    await page.goto(`./${release.path}`, { waitUntil: 'domcontentloaded' })
    await expect(page.locator('h1')).toHaveCount(1)
    await page.evaluate(() => document.fonts.ready)
    expect(
      await page.evaluate(() =>
        [...document.fonts].some(
          (font) => font.family === 'Inter' && font.status === 'loaded'
        )
      ),
      `${release.tag}: bundled handbook font`
    ).toBe(true)
    const stamp = page.getByLabel('Documentation version and source revision')
    await expect(stamp).toContainText(`Flare ${release.tag}`)
    if (release.version !== release.tag.slice(1)) {
      await expect(stamp).toContainText(`Source package v${release.version}`)
    }
    await expect(stamp).toContainText(
      release.tag === manifest.latest ? 'Latest stable' : 'Archived release'
    )
    await expect(stamp.locator('time')).toHaveText(
      release.publishedAt.slice(0, 10)
    )
    await expect(
      page
        .getByRole('link', { name: 'Versions & changes', exact: true })
        .first()
    ).toBeVisible()
  }
})

test('release list shows publication dates and links to every archive and release notes', async ({
  page,
  request,
  baseURL,
}) => {
  const { manifest } = await releaseData(request)
  await page.goto('./versions.html')
  await expect(
    page.getByRole('heading', { name: 'Browse releases', exact: true })
  ).toBeVisible()
  await expect(page.locator('.release-list li')).toHaveCount(
    manifest.releases.length
  )
  for (const release of manifest.releases) {
    const row = page.locator('.release-list li').filter({
      has: page.getByRole('link', {
        name: `Flare ${release.tag}`,
        exact: true,
      }),
    })
    await expect(row.locator('time')).toHaveText(
      release.publishedAt.slice(0, 10)
    )
    await expect(
      row.getByRole('link', { name: `Flare ${release.tag}`, exact: true })
    ).toHaveAttribute('href', resolveSitePath(baseURL, release.path))
    await expect(
      row.getByRole('link', { name: /Release notes/ })
    ).toHaveAttribute(
      'href',
      `https://github.com/FlintSH/Flare/releases/tag/${release.tag}`
    )
  }
})

test('the changelog is the one on main, one click from the release list', async ({
  page,
}) => {
  const changelog = await readFile(
    new URL('../changelog.md', import.meta.url),
    'utf8'
  )
  await page.goto('./versions.html')
  await page.getByRole('link', { name: 'changelog', exact: true }).click()
  await expect(page).toHaveURL(/changelog\.html$/)
  await expect(page.locator('.vp-doc h2').first()).toContainText(
    changelog.match(/^## (.+)$/m)[1]
  )
})

test('release navigation reloads the matching page with the correct archive asset base', async ({
  page,
  request,
  baseURL,
}) => {
  const { latest, oldest } = await releaseData(request)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('response', (response) => {
    if (
      response.status() >= 400 &&
      new URL(response.url()).origin === new URL(baseURL).origin
    )
      errors.push(`${response.status()} ${response.url()}`)
  })
  await page.goto('./')
  await page.evaluate(() => {
    window.__releaseNavigationSentinel = true
  })
  await page
    .getByLabel('Documentation release', { exact: true })
    .selectOption(oldest.tag)
  await page.getByRole('link', { name: 'View docs', exact: true }).click()
  await expect(page).toHaveURL((url) =>
    [
      new URL(oldest.path, baseURL).pathname,
      new URL(`${oldest.path}index.html`, baseURL).pathname,
    ].includes(url.pathname)
  )
  await page.waitForLoadState('networkidle')
  expect(
    await page.evaluate(() => window.__releaseNavigationSentinel)
  ).toBeUndefined()
  await expect(
    page.getByLabel('Documentation version and source revision')
  ).toContainText(`Flare ${oldest.tag}`)
  await page
    .getByRole('link', { name: 'Versions & changes', exact: true })
    .first()
    .click()
  await expect(page).toHaveURL(new URL('versions.html', baseURL).href)
  await expect(
    page.getByRole('heading', { name: 'Browse releases', exact: true })
  ).toBeVisible()
  const uniquePage = latest.pages.find(
    (entry) => !oldest.pages.some((old) => old.path === entry.path)
  )
  expect(uniquePage).toBeTruthy()
  await page.goto(`./${latest.path}${uniquePage.path}`)
  await page
    .getByLabel('Documentation release', { exact: true })
    .selectOption(oldest.tag)
  await expect(
    page.getByRole('link', { name: 'View docs', exact: true })
  ).toHaveAttribute('href', resolveSitePath(baseURL, oldest.path))
  await page.getByRole('link', { name: 'View docs', exact: true }).click()
  await expect(page).toHaveURL(new URL(oldest.path, baseURL).href)
  await page.waitForLoadState('networkidle')
  expect(errors).toEqual([])
})

for (const [width, theme] of [
  [390, 'light'],
  [1440, 'dark'],
]) {
  test(`stable archive, rolling preview, and release list fit ${width}px and pass ${theme} accessibility checks`, async ({
    page,
    request,
  }) => {
    const { manifest, oldest } = await releaseData(request)
    const rolling = manifest.rolling
    const guide = rollingGuide(rolling)
    const errors = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.setViewportSize({ width, height: 900 })
    await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: theme })
    await page.addInitScript(
      (value) => localStorage.setItem('vitepress-theme-appearance', value),
      theme
    )
    for (const path of [
      './versions.html',
      `./${oldest.path}`,
      `./${rolling.path}`,
      `./${rolling.path}${guide.path}`,
    ]) {
      await page.goto(path)
      await page.waitForLoadState('networkidle')
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth + 1
        ),
        path
      ).toBe(true)
      await expect(page.locator('h1')).toHaveCount(1)
      await expectA11y(page)
    }
    expect(errors).toEqual([])
  })
}

test('rolling docs require an explicit link and clearly return readers to stable docs', async ({
  page,
  request,
  baseURL,
}) => {
  const { manifest, latest } = await releaseData(request)
  const rolling = manifest.rolling
  const guide = rollingGuide(rolling)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('response', (response) => {
    if (
      response.status() >= 400 &&
      new URL(response.url()).origin === new URL(baseURL).origin
    )
      errors.push(`${response.status()} ${response.url()}`)
  })
  await page.goto('./versions.html')
  await expect(
    page.getByRole('note', { name: 'Rolling documentation', exact: true })
  ).toHaveCount(0)
  const link = page.getByRole('link', {
    name: 'Open rolling docs (unreleased)',
    exact: true,
  })
  await expect(link).toBeVisible()
  await expect(link).toHaveAttribute(
    'href',
    resolveSitePath(baseURL, rolling.path)
  )
  await expect(link).toHaveAttribute('target', '_self')
  await page.evaluate(() => {
    window.__rollingNavigationSentinel = true
  })
  await link.click()
  await expect(page).toHaveURL(new URL(rolling.path, baseURL).href)
  await page.waitForLoadState('networkidle')
  expect(
    await page.evaluate(() => window.__rollingNavigationSentinel)
  ).toBeUndefined()
  await expectRollingNotice(page, rolling, baseURL)
  await page.goto(`./${rolling.path}${guide.path}`)
  await expectRollingNotice(page, rolling, baseURL)
  await expect(page.locator('h1')).toHaveCount(1)
  const originalHeading = source(rolling.commit, guide.source).match(
    /^# +(.+)$/m
  )?.[1]
  expect(originalHeading).toBeTruthy()
  await expect(page.locator('h1')).toContainText(originalHeading)
  const exit = page
    .getByRole('note', { name: 'Rolling documentation', exact: true })
    .getByRole('link', { name: 'Read stable docs', exact: true })
  await expect(exit).toHaveAttribute('target', '_self')
  await page.evaluate(() => {
    window.__rollingNavigationSentinel = true
  })
  await exit.click()
  await expect(page).toHaveURL(new URL('./guide/index.html', baseURL).href)
  await page.waitForLoadState('networkidle')
  expect(
    await page.evaluate(() => window.__rollingNavigationSentinel)
  ).toBeUndefined()
  await expect(
    page.getByRole('note', { name: 'Rolling documentation', exact: true })
  ).toHaveCount(0)
  await expect(
    page.getByLabel('Documentation version and source revision')
  ).toContainText(`Flare ${latest.tag}`)
  await expect(
    page.getByLabel('Documentation version and source revision')
  ).toContainText('Latest stable')
  expect(errors).toEqual([])
})

test('rolling is excluded from stable release pickers', async ({
  page,
  request,
}) => {
  const { manifest } = await releaseData(request)
  expect(
    manifest.releases.every((release) => /^v\d+\.\d+\.\d+$/.test(release.tag))
  ).toBe(true)
  for (const path of ['./', `./${manifest.rolling.path}`]) {
    await page.goto(path)
    const values = await page
      .getByLabel('Documentation release', { exact: true })
      .locator('option:not([disabled])')
      .evaluateAll((options) => options.map((option) => option.value))
    expect(values).toEqual(manifest.releases.map((release) => release.tag))
  }
})

test('stable and rolling search keep their documentation sources separate', async ({
  page,
  request,
  baseURL,
}) => {
  const { manifest, latest } = await releaseData(request)
  const rolling = manifest.rolling
  const exclusive = rolling.pages.find(
    (entry) => !latest.pages.some((stable) => stable.path === entry.path)
  )
  const guide = exclusive || rollingGuide(rolling)
  const search = async (path) => {
    await page.goto(path)
    await page
      .getByRole('button', { name: /Search/ })
      .first()
      .click()
    await page.locator('#localsearch-input').fill(guide.title)
    const results = page.locator('.VPLocalSearchBox .results')
    await expect(results.locator('a.result, .no-results').first()).toBeVisible()
    return results
  }
  const stableResults = await search('./')
  const stableLinks = await stableResults
    .locator('a.result')
    .evaluateAll((links) => links.map((link) => link.getAttribute('href')))
  expect(
    stableLinks.every(
      (link) => !link.startsWith(resolveSitePath(baseURL, rolling.path))
    )
  ).toBe(true)
  if (exclusive)
    expect(
      stableLinks.every(
        (link) =>
          new URL(link, baseURL).pathname !==
          resolveSitePath(baseURL, exclusive.path)
      )
    ).toBe(true)
  const rollingResults = await search(`./${rolling.path}`)
  const guideHref = resolveSitePath(baseURL, `${rolling.path}${guide.path}`)
  await expect
    .poll(async () =>
      rollingResults
        .locator('a.result')
        .evaluateAll((links) =>
          links.map((link) => new URL(link.href).pathname)
        )
    )
    .toContain(guideHref)
  const target = rollingResults
    .locator(`a.result[href^="${guideHref}"]`)
    .first()
  await target.click()
  await expect(page).toHaveURL((url) => url.pathname === guideHref)
  await expectRollingNotice(page, rolling, baseURL)
})
