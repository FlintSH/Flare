import { expect, test } from '@playwright/test'
import axe from 'axe-core'
import { readFile, readdir } from 'node:fs/promises'
import { anchor } from '../../../scripts/releases/notes.mjs'

const handbookPaths = (
  await Promise.all(
    ['', 'guide/', 'hosting/', 'admin/', 'api/'].map(async (directory) =>
      (await readdir(new URL(`../${directory}`, import.meta.url)))
        .filter((file) => file.endsWith('.md'))
        .map((file) => `./${directory}${file.replace(/\.md$/, '.html')}`)
    )
  )
).flat()

// The check that visits every page is cut into parts, each its own test, so
// the workers share them.
const SWEEP_PARTS = 4
const sweepParts = Array.from({ length: SWEEP_PARTS }, (_, part) =>
  handbookPaths.filter((_, index) => index % SWEEP_PARTS === part)
)

test('visible version and source commit match the build metadata', async ({
  page,
  request,
}) => {
  const response = await request.get('./build-info.json')
  expect(response.ok()).toBe(true)
  const build = await response.json()
  expect(build.version).toMatch(/^\d+\.\d+\.\d+/)
  expect(Number.isNaN(Date.parse(build.builtAt))).toBe(false)
  for (const path of ['./', './guide/index.html']) {
    await page.goto(path)
    const stamp = page.getByLabel('Documentation version and source revision')
    await expect(stamp).toBeVisible()
    await expect(stamp).toContainText(`Flare v${build.version}`)
    if (build.commit) {
      await expect(
        stamp.getByRole('link', { name: build.shortCommit })
      ).toHaveAttribute(
        'href',
        `https://github.com/FlintSH/Flare/commit/${build.commit}`
      )
      await expect(page.locator('meta[name="flare:commit"]')).toHaveAttribute(
        'content',
        build.commit
      )
    }
    if (build.dirty) await expect(stamp).toContainText('Uncommitted changes')
  }
})

test('feature filters and search direct readers to a relevant guide', async ({
  page,
}) => {
  await page.goto('./features.html')
  const total = await page.locator('.feature-card').count()
  await page.getByRole('button', { name: 'Automate', exact: true }).click()
  await expect(page.getByRole('status')).toHaveText(
    new RegExp(`^\\s*[1-9]\\d* of ${total} features\\s*$`)
  )
  await page.getByLabel('Search features').fill('webhook')
  await expect(page.locator('.feature-card')).toHaveCount(1)
  await page.locator('.feature-card').click()
  await expect(page).toHaveURL(/api\/webhooks/)
})

test('the rename feature opens the library instructions', async ({ page }) => {
  await page.goto('./features.html')
  await page.getByLabel('Search features').fill('rename a file')
  await page.locator('.feature-card').click()
  await expect(page).toHaveURL(/guide\/library(?:\.html)?#rename-a-file/)
  await expect(page.locator('#rename-a-file')).toBeInViewport()
})

test('feature areas are in the outline and older section links still work', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('./features.html')
  const outline = page.locator('.VPDocAsideOutline')
  for (const area of ['Share', 'Organize', 'Host & administer'])
    await expect(
      outline.getByRole('link', { name: area, exact: true })
    ).toBeVisible()
  // A link to an area the filter hides brings everything back and goes there.
  await page.getByRole('button', { name: 'Automate', exact: true }).click()
  await expect(page.locator('#organize')).toBeHidden()
  await outline.getByRole('link', { name: 'Organize', exact: true }).click()
  await expect(page.locator('#organize')).toBeInViewport()
  const everything = page.getByRole('button', {
    name: 'Everything',
    exact: true,
  })
  await expect(everything).toHaveAttribute('aria-pressed', 'true')
  // The same link again, with its area already in the address and hidden.
  await page.getByRole('button', { name: 'Automate', exact: true }).click()
  await expect(page.locator('#organize')).toBeHidden()
  await outline.getByRole('link', { name: 'Organize', exact: true }).click()
  await expect(page.locator('#organize')).toBeInViewport()
  await expect(everything).toHaveAttribute('aria-pressed', 'true')
  // These ids were the section headings' before they were renamed.
  for (const id of ['choose-your-starting-point', 'know-what-you-are-choosing'])
    await expect(page.locator(`h2#${id}`)).toBeVisible()
})

test('walkthrough, screenshot dialog, and upload precedence are interactive', async ({
  page,
}) => {
  await page.goto('./demos.html')
  await page.getByRole('button', { name: '2. Upload', exact: true }).click()
  await expect(page.locator('.tour-description')).toContainText(
    'Upload options'
  )
  await page
    .getByRole('button', { name: 'Enlarge screenshot: Upload options' })
    .click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).not.toBeVisible()
  await expect(page.getByLabel('1. Starting visibility')).toBeDisabled()
  await page.getByLabel('2. Saved profile').selectOption('PUBLIC')
  await page.getByLabel('3. This upload').selectOption('PRIVATE')
  await expect(page.locator('.lab-result strong')).toHaveText('Private')
  await page.getByLabel('Use a token bound to this profile').check()
  await expect(page.getByLabel('3. This upload')).toBeDisabled()
  await expect(page.locator('.lab-result strong')).toHaveText('Public')
})

test('feature search and the screen tour lead to the guides', async ({
  page,
}) => {
  await page.goto('./features.html')
  for (const [query, guide] of [
    ['timeline', 'guide/library'],
    ['passkeys', 'guide/security'],
    ['archives', 'guide/archives'],
    ['active sessions', 'guide/account'],
    ['audit log', 'admin/audit'],
    ['invite links', 'guide/invites'],
    ['agents', 'guide/agents'],
  ]) {
    await page.getByLabel('Search features').fill(query)
    await expect(page.locator('.feature-card')).toHaveCount(1)
    await expect(page.locator('.feature-card')).toHaveAttribute(
      'href',
      new RegExp(`/${guide}\\.html$`)
    )
  }
  await page.goto('./demos.html')
  for (const [step, guide] of [
    ['6. Roles', 'admin/roles'],
    ['7. Sign-in', 'guide/security'],
    ['8. Sessions', 'guide/account'],
    ['9. Audit log', 'admin/audit'],
    ['11. Archives', 'guide/archives'],
    ['12. Invites', 'guide/invites'],
  ]) {
    await page.getByRole('button', { name: step, exact: true }).click()
    await expect(page.locator('.tour-description a')).toHaveAttribute(
      'href',
      new RegExp(`/${guide}\\.html$`)
    )
  }
})

test('every recording loads when asked and never plays by itself', async ({
  page,
}) => {
  await page.goto('./demos.html')
  const videos = await page.locator('.demo-video').all()
  expect(videos.length).toBeGreaterThan(0)
  for (const video of videos) {
    const label = await video.getAttribute('aria-label')
    await expect(video, label).toHaveAttribute('preload', 'none')
    expect(await video.getAttribute('autoplay'), label).toBeNull()
    await video.evaluate((element) => element.play())
    await expect
      .poll(() => video.evaluate((element) => element.currentTime), label)
      .toBeGreaterThan(0)
    await video.evaluate((element) => element.pause())
    expect(
      await video.evaluate((element) => element.duration),
      label
    ).toBeGreaterThan(1)
  }
})

test('API builder generates valid examples without contacting an instance', async ({
  page,
}) => {
  const requests = []
  page.on('request', (req) => {
    if (req.url().includes('example.test')) requests.push(req.url())
  })
  await page.goto('./demos.html')
  await page.getByLabel('Instance URL').fill('https://demo.example.test')
  await page.getByLabel('Operation', { exact: true }).selectOption('createUrl')
  await expect(page.locator('.demo-code')).toContainText(
    'https://demo.example.test/api/urls'
  )
  await expect(page.locator('.demo-code')).toContainText('FLARE_TOKEN')
  await page.getByRole('button', { name: 'JavaScript', exact: true }).click()
  await expect(page.locator('.demo-code')).toContainText("method: 'POST'")
  await page
    .getByLabel('Operation', { exact: true })
    .selectOption('selectedFiles')
  await expect(page.locator('.demo-code')).toContainText(
    '/api/files?ids=FILE_ID_1,FILE_ID_2&limit=100'
  )
  await expect(page.locator('.demo-code')).toContainText("method: 'GET'")
  await expect(
    page.getByText('Replace FILE_ID_1 and FILE_ID_2', { exact: false })
  ).toBeVisible()
  await page
    .getByLabel('Instance URL')
    .fill('https://user:password@example.test/path')
  await expect(page.getByRole('button', { name: 'Copy code' })).toBeDisabled()
  expect(requests).toEqual([])
})

test('local full-text search finds the webhook reference', async ({ page }) => {
  await page.goto('./')
  await page
    .getByRole('button', { name: /Search/ })
    .first()
    .click()
  await page.locator('#localsearch-input').fill('X-Flare-Signature')
  await expect(page.locator('.VPLocalSearchBox')).toContainText(/webhook/i)
})

for (const [theme, width] of [
  ['dark', 1440],
  ['light', 390],
]) {
  for (const [part, paths] of sweepParts.entries()) {
    test(`pages fit ${width}px, load without errors, and pass the WCAG checks in the ${theme} theme (part ${part + 1} of ${SWEEP_PARTS})`, async ({
      page,
    }) => {
      test.setTimeout(180_000)
      await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: theme })
      await page.addInitScript(
        (value) => localStorage.setItem('vitepress-theme-appearance', value),
        theme
      )
      await page.setViewportSize({ width, height: 900 })
      const errors = []
      page.on('pageerror', (error) => errors.push(error.message))
      page.on('response', (response) => {
        if (response.status() >= 400)
          errors.push(`${response.status()} ${response.url()}`)
      })
      for (const path of paths) {
        await page.goto(path)
        await page.waitForLoadState('networkidle')
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= window.innerWidth + 1
          ),
          path
        ).toBe(true)
        expect(await page.locator('h1').count(), path).toBe(1)
        expect(
          await page
            .locator('img')
            .evaluateAll(
              (images) =>
                images.filter(
                  (image) =>
                    image.loading !== 'lazy' &&
                    (!image.complete || image.naturalWidth === 0)
                ).length
            ),
          path
        ).toBe(0)
        await page.addScriptTag({ content: axe.source })
        const violations = await page.evaluate(async () => {
          const result = await window.axe.run(document, {
            runOnly: {
              type: 'tag',
              values: ['wcag2a', 'wcag2aa', 'wcag21aa'],
            },
          })
          return result.violations.map((item) => ({
            rule: item.id,
            nodes: item.nodes.map((node) => node.target),
          }))
        })
        expect(violations, path).toEqual([])
      }
      expect(errors).toEqual([])
    })
  }
}

test('role simulation explains additive grants and token scope intersection', async ({
  page,
}) => {
  await page.goto('./admin/roles.html')
  const lab = page.getByLabel('Role permissions demonstration')
  const result = lab.getByRole('status')
  await expect(result).toContainText('Dashboard upload: Allowed')
  await lab.getByLabel('Everyone grants uploads').uncheck()
  await expect(result).toContainText('Dashboard upload: Denied')
  await expect(result).toContainText('Named-token upload: Denied')
  await lab.getByLabel('Assign Contributors (grants uploads)').check()
  await expect(result).toContainText('Named-token upload: Allowed')
  await lab.getByLabel('Named token has files:upload scope').uncheck()
  await lab
    .getByLabel('Assign Admin (grants Administrator)', { exact: true })
    .check()
  await expect(result).toContainText('Dashboard upload: Allowed')
  await expect(result).toContainText('Named-token upload: Denied')
  await lab.getByLabel('Named token has files:upload scope').check()
  await expect(result).toContainText('Named-token upload: Allowed')
})

test('development preview explains where dated release docs are available', async ({
  page,
}) => {
  await page.goto('./versions.html')
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(
    'Documentation versions and changes'
  )
  await expect(page.locator('.version-notice')).toContainText(
    'Development preview'
  )
  await expect(
    page.getByRole('link', {
      name: 'Open rolling docs (unreleased)',
      exact: true,
    })
  ).toHaveCount(0)
  await expect(page.locator('.version-notice')).toContainText(
    'npm run build:releases --prefix docs/site'
  )
  await expect(
    page.getByLabel('Documentation version and source revision')
  ).toContainText('Development preview')
})

test('release notes link to headings the changelog has', async ({ page }) => {
  const changelog = await readFile(
    new URL('../changelog.md', import.meta.url),
    'utf8'
  )
  const versions = [...changelog.matchAll(/^## (\d.*)$/gm)]
  expect(versions.length).toBeGreaterThan(0)
  await page.goto('./changelog.html')
  for (const [, version] of versions)
    await expect(page.locator(`[id="${anchor(version)}"]`)).toContainText(
      version
    )
})
