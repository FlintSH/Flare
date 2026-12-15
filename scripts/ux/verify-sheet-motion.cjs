/* eslint-disable @typescript-eslint/no-require-imports */
// Run with FLARE_UX_ORIGIN, FLARE_UX_EMAIL and FLARE_UX_PASSWORD against a
// disposable local account with a file and a short link. Only signs in and
// navigates. Run npm ci --prefix docs/site and install Playwright Chromium first.
const assert = require('node:assert/strict')
const {
  chromium,
  expect,
} = require('../../docs/site/node_modules/@playwright/test')

const { FLARE_UX_ORIGIN, FLARE_UX_EMAIL, FLARE_UX_PASSWORD } = process.env
const { origin, hostname, protocol } = new URL(FLARE_UX_ORIGIN)
assert(
  ['localhost', '127.0.0.1', '[::1]'].includes(hostname) &&
    ['http:', 'https:'].includes(protocol),
  'Use a disposable loopback instance.'
)
assert(
  FLARE_UX_EMAIL && FLARE_UX_PASSWORD,
  'Set FLARE_UX_EMAIL and FLARE_UX_PASSWORD.'
)

// Capture events on the document before opening. The closing panel is inert
// and gone by the time focus returns, so polling a dialog would miss its exit.
function observeMotion() {
  const events = []
  document.addEventListener(
    'animationend',
    (event) => {
      const element = event.target
      const panel = element.matches('[role="dialog"]')
      if (!panel && !element.matches('[data-flare-scrim]')) return
      events.push({
        part: panel ? 'panel' : 'backdrop',
        state: element.dataset.state,
        ms: event.elapsedTime * 1000,
        inert: element.inert,
      })
    },
    true
  )
  return events
}

async function check(page, kind, close, reducedMotion) {
  await page.emulateMedia({ reducedMotion })
  const path = kind === 'file' ? '/dashboard' : '/dashboard/urls'
  await page.goto(origin + path)
  const opener = page.locator('a[data-sheet-opener]').first()
  await expect(opener).toBeVisible()
  const id = await opener.getAttribute('data-sheet-opener')
  const original = page.url()
  const events = await page.evaluateHandle(observeMotion)
  await opener.click()
  await page.waitForURL((url) => url.searchParams.get(kind) === id)
  const panel = page.getByRole('dialog')
  await expect(panel).toBeFocused()
  await expect(panel).toHaveAttribute('aria-busy', 'false')
  // Finish entering before closing, without sleeping or disabling animations.
  await panel.evaluate((element) =>
    Promise.all(element.getAnimations().map((a) => a.finished))
  )
  if (close === 'Back') await page.goBack()
  else await page.keyboard.press('Escape')
  await expect(page).toHaveURL(original)
  await expect(page.locator('[role="dialog"], [data-flare-scrim]')).toHaveCount(
    0
  )
  await expect(opener).toBeFocused()
  await expect(opener).toHaveAttribute('data-sheet-opener', id)
  const completed = await events.jsonValue()
  await events.dispose()
  const label = `${kind} / ${close} / ${reducedMotion}`
  if (reducedMotion === 'reduce') {
    // No animation at all is valid too.
    assert(
      completed.every((event) => event.ms < 1),
      `${label} still animates`
    )
  } else {
    for (const state of ['open', 'closed']) {
      const row = completed.filter((event) => event.state === state)
      const sheet = row.find((event) => event.part === 'panel')
      const backdrop = row.find((event) => event.part === 'backdrop')
      assert(sheet && backdrop, `${label} skipped the ${state} animation`)
      assert(
        sheet.ms > 0 && sheet.ms === backdrop.ms,
        `${label} animations out of sync`
      )
      assert.equal(
        sheet.inert,
        state === 'closed',
        `${label} incorrect panel interactivity`
      )
    }
  }
  console.log(
    'PASS',
    label,
    completed
      .filter((event) => event.part === 'panel')
      .map((event) => `${event.state} ${event.ms}ms`)
      .join(', ')
  )
}

async function main() {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage()
    page.setDefaultTimeout(10000)
    await page.route('**/*', (route) =>
      new URL(route.request().url()).origin === origin
        ? route.continue()
        : route.abort()
    )
    await page.goto(origin + '/auth/login')
    await page.getByLabel('Email address').fill(FLARE_UX_EMAIL)
    await page.getByLabel('Password', { exact: true }).fill(FLARE_UX_PASSWORD)
    await page.getByRole('button', { name: 'Sign in', exact: true }).click()
    await page.waitForURL(origin + '/dashboard')
    for (const motion of ['no-preference', 'reduce'])
      for (const kind of ['file', 'link'])
        for (const close of ['Escape', 'Back'])
          await check(page, kind, close, motion)
  } finally {
    await browser.close()
  }
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
