import { readFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'
import { readPalette } from '../scripts/appearance-assets.mjs'

const source = await readFile(
  new URL('../../../lib/customization/defaults.ts', import.meta.url),
  'utf8'
)

test('full-width navigation fits narrow phones, tablets, and desktop breakpoints', async ({
  page,
}) => {
  for (const width of [320, 768, 960, 1280]) {
    await page.setViewportSize({ width, height: 900 })
    for (const path of ['./', './hosting/docker.html']) {
      await page.goto(path)
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth
        ),
        `${path} at ${width}px`
      ).toBe(true)
      const header = page.locator('.VPNavBar > .wrapper > .container')
      const box = await header.boundingBox()
      expect(box.x).toBeGreaterThanOrEqual(0)
      expect(box.x + box.width).toBeLessThanOrEqual(width)
    }
  }
})

for (const theme of ['dark', 'light']) {
  test(`${theme} docs load the real Flare palette and bundled typefaces`, async ({
    page,
  }) => {
    await page.addInitScript(
      (value) => localStorage.setItem('vitepress-theme-appearance', value),
      theme
    )
    await page.goto('./')
    await page.evaluate(() => document.fonts.ready)
    const palette = readPalette(source, `${theme.toUpperCase()}_PALETTE`)
    const colors = await page.evaluate(() => {
      const style = getComputedStyle(document.documentElement)
      return {
        background: style.getPropertyValue('--background').trim(),
        primary: style.getPropertyValue('--primary').trim(),
        card: style.getPropertyValue('--card').trim(),
        fonts: [...document.fonts]
          .filter((font) => font.status === 'loaded')
          .map((font) => font.family),
      }
    })
    expect(colors).toMatchObject({
      background: palette.background,
      primary: palette.primary,
      card: palette.card,
    })
    expect(colors.fonts).toContain('Inter')
    expect(colors.fonts).toContain('Bricolage Grotesque')
    const stylesheet = page.locator('link[href$="flare-theme.css"]')
    const response = await page.request.get(
      await stylesheet.getAttribute('href')
    )
    expect(response.ok()).toBe(true)
    await expect(
      page.getByRole('link', { name: 'Get Flare', exact: true }).first()
    ).toBeVisible()
  })
}

test('product homepage introduces Flare and leads into installation and documentation', async ({
  page,
}) => {
  await page.goto('./')
  await expect(page.locator('.product-home')).toBeVisible()
  await expect(page.locator('h1')).toHaveText('Your own file host.')
  for (const image of await page.locator('.product-home img:visible').all()) {
    await image.scrollIntoViewIfNeeded()
    await expect
      .poll(() => image.evaluate((element) => element.naturalWidth))
      .toBeGreaterThan(0)
  }
  await page
    .getByRole('link', { name: 'Read the docs', exact: true })
    .first()
    .click()
  await expect(page).toHaveURL(/guide\/(?:index\.html)?$/)
  await expect(page.locator('h1')).toContainText('Your first')
  await page.goto('./')
  await page
    .getByRole('link', { name: 'Get Flare', exact: true })
    .first()
    .click()
  await expect(page).toHaveURL(/hosting\/(?:index\.html)?$/)
  await expect(page.locator('h1')).toBeVisible()
})

test('mobile readers can open the sidebar and navigate', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('./guide/index.html')
  const menu = page.getByRole('button', { name: 'Menu', exact: true })
  await menu.click()
  const sidebar = page.locator('.VPSidebar')
  await expect(sidebar).toBeVisible()
  await sidebar.getByRole('link', { name: 'Upload files', exact: true }).click()
  await expect(page).toHaveURL(/guide\/uploading\.html$/)
  await expect(page.locator('h1')).toBeVisible()
  await expect(menu).toHaveAttribute('aria-expanded', 'false')
  await page.getByRole('button', { name: 'mobile navigation' }).click()
  await expect(
    page
      .locator('.VPNavScreen')
      .getByRole('link', { name: 'Features', exact: true })
  ).toBeVisible()
  await expect
    .poll(() =>
      page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)
    )
    .toBe(true)
})

test('search and screenshot dialogs keep keyboard focus and readable controls', async ({
  page,
}) => {
  await page.goto('./demos.html')
  await page
    .getByRole('button', { name: /Search/ })
    .first()
    .click()
  await expect(page.locator('#localsearch-input')).toBeFocused()
  await page.locator('#localsearch-input').fill('webhook')
  // The first search downloads and builds the whole index (about 1 MB),
  // which can take a shared CI runner longer than the default 5 seconds.
  await expect(page.locator('.VPLocalSearchBox')).toContainText(/webhook/i, {
    timeout: 20_000,
  })
  await expect(
    page.locator('.VPLocalSearchBox .result:not(.selected) .excerpt').first()
  ).toHaveCSS('opacity', '1')
  await expect(page.locator('.VPLocalSearchBox .result').first()).not.toHaveCSS(
    'background-color',
    'rgba(0, 0, 0, 0)'
  )
  await page.keyboard.press('Escape')
  await expect(page.locator('.VPLocalSearchBox')).not.toBeVisible()
  const screenshot = page.locator('.demo-tour .screenshot-button')
  await screenshot.click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole('button', { name: /Close/ })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(screenshot).toBeFocused()
})
