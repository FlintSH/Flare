/* eslint-disable @typescript-eslint/no-require-imports */
// Walks the dashboard as a person does and reports every loading state that
// shows on the way: skeletons, placeholder cards, "Loading…" and "Opening…"
// text, and busy regions, but only those actually visible (a state that waits
// before fading in and is gone by then doesn't count). Steps that only show
// what was already loaded must show none. Seed the database with
// scripts/perf/seed.cjs first; the walk uploads one small image and deletes
// it again.
//
//   node scripts/perf/loading-states.cjs --base http://localhost:3311
//   node scripts/perf/loading-states.cjs --base http://localhost:3311 \
//     --before http://localhost:3312 --out results/loading-states.json
const { writeFileSync } = require('node:fs')
const { chromium } = require('../../docs/site/node_modules/@playwright/test')
const sharp = require('../../docs/site/node_modules/sharp')

const args = Object.fromEntries(
  process.argv
    .slice(2)
    .map((value, index, all) =>
      value.startsWith('--') ? [value.slice(2), all[index + 1]] : null
    )
    .filter(Boolean)
)
if (!args.base) throw new Error('Pass --base, the server to check.')

const EMAIL = 'perf-owner@example.test'
const PASSWORD = 'Perf-bench-only-2026!'

// Runs in the page: records each visible loading state once.
function watchLoadingStates() {
  window.__loadingStates = []
  // Cleared at each step, so an element reused for a second loading state
  // (a status line, say) counts again.
  window.__loadingSeen = new WeakSet()
  const visible = (element) => {
    const box = element.getBoundingClientRect()
    if (!box.width || !box.height) return false
    for (let node = element; node; node = node.parentElement) {
      const style = getComputedStyle(node)
      if (style.visibility === 'hidden' || Number(style.opacity) < 0.05)
        return false
    }
    return true
  }
  const scan = () => {
    for (const element of document.querySelectorAll(
      '[role=status], .animate-pulse, [aria-busy=true]'
    )) {
      if (
        window.__loadingSeen.has(element) ||
        element.classList.contains('sr-only')
      )
        continue
      const label =
        element.getAttribute('aria-label') || element.textContent || ''
      const loading =
        element.matches('.animate-pulse, [aria-busy=true]') ||
        /loading|opening/i.test(label)
      if (!loading || !visible(element)) continue
      window.__loadingSeen.add(element)
      window.__loadingStates.push(
        element.matches('.animate-pulse')
          ? 'skeleton'
          : label.trim().slice(0, 40) || 'busy'
      )
    }
  }
  new MutationObserver(scan).observe(document, {
    subtree: true,
    childList: true,
    attributes: true,
  })
  setInterval(scan, 16)
}

async function signIn(context, base) {
  const csrf = await context.request.get(`${base}/api/auth/csrf`)
  const { csrfToken } = await csrf.json()
  await context.request.post(`${base}/api/auth/callback/credentials`, {
    form: {
      csrfToken,
      email: EMAIL,
      password: PASSWORD,
      json: 'true',
      callbackUrl: `${base}/dashboard`,
    },
  })
}

async function walk(browser, base, image) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
  })
  await signIn(context, base)
  await context.addInitScript(watchLoadingStates)
  const page = await context.newPage()
  // A second browser on the same account changes the library meanwhile.
  const elsewhere = await browser.newContext()
  await signIn(elsewhere, base)
  const steps = []
  const step = async (name, settled, action) => {
    await page.evaluate(() => {
      window.__loadingStates = []
      window.__loadingSeen = new WeakSet()
    })
    await action()
    await page.waitForTimeout(1200)
    const states = await page.evaluate(() => window.__loadingStates)
    steps.push({ name, settled, states: [...new Set(states)] })
  }
  const cards = page.locator('a[data-sheet-opener]')
  // People reach for a link a moment before they click it.
  const go = async (path) => {
    // Profile is in the account menu.
    if (path === '/dashboard/profile')
      await page.getByRole('button', { name: 'Account menu' }).click()
    const link = page
      .locator(`header a[href="${path}"], [role=menu] a[href="${path}"]`)
      .first()
    await link.hover()
    await page.waitForTimeout(150)
    await link.click()
    await page.waitForURL(
      (url) => url.pathname === path && !url.searchParams.has('file')
    )
  }

  await step('Open Files', false, async () => {
    await page.goto(`${base}/dashboard`)
    await cards.first().waitFor()
  })
  const photo = cards.filter({ has: page.locator('img') }).first()
  await step('Open a photo’s sheet', true, async () => {
    await photo.hover()
    await page.waitForTimeout(150)
    await photo.click()
    await page.locator('a[title="View full size"]').waitFor()
  })
  await step('Open the full-screen viewer', false, () =>
    page.locator('a[title="View full size"]').click()
  )
  await step('Close the viewer', true, () => page.keyboard.press('Escape'))
  await step('Close the sheet', true, () => page.keyboard.press('Escape'))
  await step('Open a sheet and step to the next file', true, async () => {
    await cards.nth(4).click()
    await page.waitForTimeout(300)
    await page.keyboard.press('ArrowRight')
  })
  await step('Back closes the sheet', true, () => page.goBack())
  await step('Refresh files', true, () =>
    page.getByRole('button', { name: 'Refresh files' }).click()
  )
  await step('Go to Links for the first time', false, () =>
    go('/dashboard/urls')
  )
  await step('Return to Files', true, () => go('/dashboard'))
  await step('Return to Links', true, () => go('/dashboard/urls'))
  const name = `loading-states-${Date.now()}.png`
  const upload = await elsewhere.request.post(`${base}/api/files`, {
    multipart: { file: { name, mimeType: 'image/png', buffer: image } },
  })
  if (!upload.ok()) throw new Error(`Upload failed: ${upload.status()}`)
  await step('Return to Files after an upload elsewhere', true, () =>
    go('/dashboard')
  )
  const first = await cards.first().getAttribute('aria-label')
  if (first !== `Open ${name}`)
    throw new Error(`Files didn't show the new upload first (${first}).`)
  await step('Go to Profile for the first time', false, () =>
    go('/dashboard/profile')
  )
  await step('Return to Profile from Files', true, async () => {
    await go('/dashboard')
    await go('/dashboard/profile')
  })
  const list = await (
    await elsewhere.request.get(
      `${base}/api/files?search=${encodeURIComponent(name)}`
    )
  ).json()
  const uploaded = (list.data ?? list).find((file) => file.name === name)
  if (uploaded)
    await elsewhere.request.delete(`${base}/api/files/${uploaded.id}`)
  await step('Return to Files after a delete elsewhere', true, () =>
    go('/dashboard')
  )
  const after = await cards.first().getAttribute('aria-label')
  if (after === `Open ${name}`)
    throw new Error('Files still showed the deleted upload.')
  await elsewhere.close()
  await context.close()
  return steps
}

;(async () => {
  const image = await sharp({
    create: {
      width: 320,
      height: 240,
      channels: 3,
      background: { r: 220, g: 90, b: 40 },
    },
  })
    .png()
    .toBuffer()
  const browser = await chromium.launch(
    process.env.PW_CHROMIUM_EXECUTABLE_PATH
      ? { executablePath: process.env.PW_CHROMIUM_EXECUTABLE_PATH }
      : {}
  )
  const results = {}
  try {
    if (args.before) results.before = await walk(browser, args.before, image)
    results.after = await walk(browser, args.base, image)
  } finally {
    await browser.close()
  }
  let failed = false
  for (const [index, { name, settled, states }] of results.after.entries()) {
    const before = results.before?.[index].states
    const shown = (list) => (list.length ? list.join(', ') : 'none')
    console.log(
      `${settled && states.length ? '✗' : ' '} ${name}: ${shown(states)}${
        before ? `  (before: ${shown(before)})` : ''
      }`
    )
    if (settled && states.length) failed = true
  }
  if (args.out) writeFileSync(args.out, JSON.stringify(results, null, 2))
  if (failed) {
    console.error('A step that shows loaded files showed a loading state.')
    process.exit(1)
  }
})().catch((error) => {
  console.error(error)
  process.exit(1)
})
