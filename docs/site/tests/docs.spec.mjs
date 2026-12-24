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
