/* eslint-disable @typescript-eslint/no-require-imports */
// Exercise the real server and seeded account. Only the explicit recovery check
// aborts one network request; all recordings use real, successful server responses.
const assert = require('node:assert/strict')
const { execFile } = require('node:child_process')
const { mkdir, mkdtemp, rmdir, writeFile } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const path = require('node:path')
const { promisify } = require('node:util')
const { checkRecordingEncoder, encodeRecording } = require('./recording.cjs')
const {
  chromium,
  expect: baseExpect,
} = require('../../docs/site/node_modules/@playwright/test')
const sharp = require('../../docs/site/node_modules/sharp')
const expect = baseExpect.configure({ timeout: 90_000 })
const execFileAsync = promisify(execFile)

const origin = process.env.FLARE_TIMELINE_TEST_ORIGIN || 'http://localhost:3064'
const target = new URL(origin)
if (target.hostname !== 'localhost' || target.protocol !== 'http:')
  throw new Error('Use a disposable localhost instance matching NEXTAUTH_URL.')
const screenshots = process.env.FLARE_TIMELINE_SCREENSHOTS
const videos = process.env.FLARE_TIMELINE_VIDEOS
const results = []
function passed(message) {
  results.push(message)
  console.log(`PASS: ${message}`)
}
const evidence = {
  accountFiles: 12_000,
  browser: 'Chromium',
  timezone: 'UTC',
  samples: [],
  archiveSelections: [],
}

async function context(browser, storageState, mobile = false, record = false) {
  const recordingDirectory =
    record && videos
      ? await mkdtemp(path.join(tmpdir(), 'flare-timeline-recording-'))
      : undefined
  const ctx = await browser.newContext({
    ...(storageState ? { storageState } : {}),
    viewport: mobile
      ? { width: 390, height: 844 }
      : { width: 1440, height: 1000 },
    colorScheme: 'dark',
    reducedMotion: 'reduce',
    timezoneId: 'UTC',
    ...(record && videos
      ? {
          recordVideo: {
            dir: recordingDirectory,
            size: mobile
              ? { width: 390, height: 844 }
              : { width: 1440, height: 1000 },
          },
        }
      : {}),
  })
  await ctx.addInitScript(() => {
    const hideDevIndicator = () => {
      if (!document.documentElement) return
      const style = document.createElement('style')
      style.textContent = 'nextjs-portal { display: none !important; }'
      document.documentElement.appendChild(style)
    }
    document.addEventListener('DOMContentLoaded', hideDevIndicator, {
      once: true,
    })
  })
  const page = await ctx.newPage()
  page.setDefaultTimeout(90_000)
  return { ctx, page }
}

async function ready(page) {
  await expect(
    page.getByRole('list', { name: 'Your files', exact: true })
  ).toHaveAttribute('aria-busy', 'false')
  await expect(
    page.locator('[data-file-index] a[aria-label^="Open "]').first()
  ).toBeAttached()
}

// Order and grouping live in the Sort menu; each choice closes it.
async function chooseInSortMenu(page, name) {
  await page.getByRole('button', { name: /^Sort files/ }).click()
  await page.getByRole('menuitemradio', { name, exact: true }).click()
  await ready(page)
}

async function resetOrder(page) {
  await chooseInSortMenu(page, 'Newest first')
  await chooseInSortMenu(page, 'None')
}

async function dateSlider(page) {
  const slider = page.getByRole('slider', { name: 'Browse files by date' })
  // A dialog that is still closing would hide the rail or count as open.
  await expect(
    page.locator('[role="dialog"][data-state="closed"], [data-aria-hidden]')
  ).toHaveCount(0)
  if (!(await slider.isVisible())) {
    // On narrow screens Browse by date is in the Sort menu. A person scrolls
    // back to that button first; the checks open the menu where they are, so
    // keep focusing the off-screen button, then and when the menu closes,
    // from scrolling the page and moving the browsing anchor.
    await page
      .getByRole('button', { name: /^Sort files/ })
      .evaluate((button) => {
        const focus = button.focus.bind(button)
        button.focus = (options) => focus({ ...options, preventScroll: true })
        button.focus()
      })
    await page.keyboard.press('Enter')
    // The menu sits by its trigger, which may be above the viewport, so
    // choose the item from the keyboard too.
    const item = page.getByRole('menuitem', {
      name: 'Browse by date…',
      exact: true,
    })
    await expect(item).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(slider).toBeVisible()
  }
  return slider
}

async function top(page) {
  await (await dateSlider(page)).press('Home')
  await ready(page)
  await expect(page.locator('[data-file-index="0"]')).toBeAttached()
  await page.keyboard.press('Escape')
  await page.evaluate(() => window.scrollTo(0, 0))
  // Let the jump settle before anything reopens the date dialog.
  await expect.poll(() => page.evaluate(() => scrollY)).toBe(0)
  await ready(page)
}

// A card's hover veil fails the contrast check while it fades in, so an
// accessibility scan needs nothing under the pointer and no running transition.
async function clearPointer(page) {
  await page.mouse.move(0, 0)
  await page.waitForFunction(() =>
    document
      .getAnimations()
      .every(
        (animation) =>
          !(animation instanceof CSSTransition) ||
          animation.playState !== 'running'
      )
  )
}

async function verifyGlobalSearch(page) {
  const scoped = origin + '/dashboard?folder=unfiled&visibility=public'
  await page.goto(scoped)
  await ready(page)
  const field = page.getByRole('combobox', { name: 'Search', exact: true })
  const all = page.getByRole('option', { name: /^All files matching/ })
  await page.keyboard.press('Control+k')
  await field.fill('Alpine')
  await expect(all).toContainText('Leaves Unfiled and clears the filter')
  await expect(page).toHaveURL(scoped)
  await field.fill('https://example.test/')
  await expect(all).toHaveCount(0)
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await expect(field).toBeHidden()
  await expect(page).toHaveURL(scoped)
  await page.keyboard.press('Control+k')
  await field.fill('Alpine')
  await all.click()
  await expect(page).toHaveURL(origin + '/dashboard?search=Alpine')
  await ready(page)
  passed(
    'Global search leaves Files unchanged until All files matching is chosen'
  )
}

async function verifyArchiveSelection(page) {
  const selectedNames = [
    'Alpine morning 00001.webp',
    'Pacific coast 00002.webp',
  ]
  const archiveRequests = []
  const onRequest = (request) => {
    if (
      request.method() === 'POST' &&
      new URL(request.url()).pathname === '/api/files/archive'
    ) {
      archiveRequests.push(request.postDataJSON())
    }
  }
  page.on('request', onRequest)
  try {
    await top(page)
    await page
      .getByRole('button', { name: 'Select files', exact: true })
      .click()
    for (const name of selectedNames) {
      await page
        .getByRole('checkbox', { name: `Select ${name}`, exact: true })
        .check()
    }
    // A date-rail seek releases the row retained for keyboard focus.
    await top(page)
    const selectedCards = page.locator(
      '[data-file-index="0"], [data-file-index="1"]'
    )
    for (let step = 0; step < 10; step++) {
      await page.mouse.wheel(0, 600)
      await page.waitForTimeout(200)
      if ((await selectedCards.count()) === 0) break
    }
    await ready(page)
    await expect(selectedCards).toHaveCount(0, { timeout: 15_000 })
    await expect(
      page.getByText('2 selected · up to 100', { exact: true })
    ).toBeInViewport()
    if (page.viewportSize().width < 640) {
      const actions = page.getByRole('button', { name: 'Actions', exact: true })
      await expect(actions).toHaveAttribute('aria-expanded', 'false')
      await expect(
        page.getByRole('button', { name: 'Create archive' })
      ).toBeHidden()
      await actions.click()
      await expect(actions).toHaveAttribute('aria-expanded', 'true')
    }
    await page
      .getByRole('button', { name: 'Create archive', exact: true })
      .click()
    const dialog = page.getByRole('dialog', {
      name: 'Create archive',
      exact: true,
    })
    await expect(dialog).toBeVisible()
    await expect(dialog).toContainText(/2 files, .+ in total\./)
    await dialog.getByText('Selected files (2)', { exact: true }).click()
    const members = dialog.getByRole('list', {
      name: 'Selected archive files',
      exact: true,
    })
    await expect(members.getByRole('listitem')).toHaveCount(2)
    assert.deepEqual(
      await members.locator('li > span:first-child').allTextContents(),
      selectedNames
    )
    await expect(
      dialog.getByRole('textbox', { name: 'Archive name', exact: true })
    ).toHaveValue('Archive.zip')
    await expect(
      dialog.getByRole('combobox', { name: 'Format', exact: true })
    ).toHaveText('ZIP')
    await expect(
      dialog.getByRole('combobox', { name: 'Upload profile', exact: true })
    ).toHaveText('Private (no profile)')
    await expect(
      dialog.getByRole('button', { name: 'Create archive', exact: true })
    ).toBeEnabled()
    if (page.viewportSize().width > 1000)
      await screenshot(page, 'library-archive')
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(dialog).toBeHidden()
    await expect(
      page.getByText('2 selected · up to 100', { exact: true })
    ).toBeInViewport()
    assert.deepEqual(
      archiveRequests,
      [],
      'Opening and canceling the dialog must not create an archive'
    )
    evidence.archiveSelections.push({
      viewport: page.viewportSize(),
      selectedNames,
      submitted: false,
    })
    await page.getByRole('button', { name: 'Done', exact: true }).click()
    await top(page)
    passed(
      `Create archive retains both unmounted selections at ${page.viewportSize().width}px; Cancel keeps selection without creating a file`
    )
  } finally {
    page.off('request', onRequest)
  }
}

async function columns(page, count) {
  await expect
    .poll(() =>
      page
        .locator('[data-row] > .grid')
        .first()
        .evaluate(
          (element) =>
            getComputedStyle(element).gridTemplateColumns.trim().split(/\s+/)
              .length
        )
    )
    .toBe(count)
}

async function firstVisibleIndex(page) {
  const index = await page.evaluate(
    () =>
      [...document.querySelectorAll('[data-file-index]')].find((element) => {
        const box = element.getBoundingClientRect()
        return box.bottom > 96 && box.top < innerHeight
      })?.dataset.fileIndex
  )
  assert.notEqual(index, undefined, 'The library has a visible file anchor')
  return index
}

async function screenshot(page, name) {
  if (!screenshots) return
  if (name === 'library-date-jump' || name === 'library-mobile') {
    if (name === 'library-mobile') {
      await page.mouse.wheel(0, 360)
      await ready(page)
    }
    const rail = await dateSlider(page)
    await rail.evaluate((element) => element.blur())
    await rail.hover()
  }
  await page.evaluate(async () => {
    await document.fonts.ready
    await Promise.all(
      [...document.images]
        .filter((image) => {
          const box = image.getBoundingClientRect()
          return box.bottom > 0 && box.top < innerHeight
        })
        .map((image) => image.decode().catch(() => {}))
    )
  })
  await mkdir(screenshots, { recursive: true })
  // A large native scroll can leave Chromium's compositor one frame behind the
  // DOM. Capture a settled real frame, never a background-only transition.
  let bytes
  for (let attempt = 0; attempt < 4; attempt++) {
    await page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve))
        )
    )
    bytes = await page.screenshot({ animations: 'disabled' })
    const stats = await sharp(bytes).stats()
    if (stats.channels.slice(0, 3).some(({ stdev }) => stdev > 5)) break
    if (attempt === 3)
      throw new Error(
        `The ${name} screenshot remained blank after the scroll settled.`
      )
    await page.waitForTimeout(150)
  }
  await sharp(bytes)
    .webp({ quality: 88 })
    .toFile(path.join(screenshots, `${name}.webp`))
}

async function cardHeights(
  page,
  selector = '[data-file-index] > :first-child'
) {
  return page.evaluate(
    (selector) => [
      ...new Set(
        [...document.querySelectorAll(selector)].map(
          (card) => Math.round(card.getBoundingClientRect().height * 10) / 10
        )
      ),
    ],
    selector
  )
}

async function sample(page, stage) {
  const value = await page.evaluate(() => ({
    mountedFiles: document.querySelectorAll('[data-file-index]').length,
    mountedRows: document.querySelectorAll('[data-row]').length,
    firstMounted: Number(
      document.querySelector('[data-file-index]')?.dataset.fileIndex
    ),
    lastMounted: Number(
      [...document.querySelectorAll('[data-file-index]')].at(-1)?.dataset
        .fileIndex
    ),
    date: document
      .querySelector('[role="slider"]')
      ?.getAttribute('aria-valuetext'),
    horizontalOverflow: document.documentElement.scrollWidth > innerWidth,
  }))
  // Cards with and without tags or a folder.
  value.cardHeights = await cardHeights(page)
  assert.ok(
    value.mountedFiles <= 100,
    `${stage}: ${value.mountedFiles} mounted cards`
  )
  assert.ok(
    value.cardHeights.length <= 1,
    `${stage}: mounted cards share one height (${value.cardHeights.join(', ')})`
  )
  assert.equal(
    value.horizontalOverflow,
    false,
    `${stage}: no horizontal overflow`
  )
  evidence.samples.push({ stage, ...value })
  console.log(
    `CHECK: ${stage} (${value.mountedFiles} mounted cards, ${value.date})`
  )
  return value
}

async function pause(page, ms = 1000) {
  if (videos) await page.waitForTimeout(ms)
}

async function saveRecording(video, name) {
  const source = await video.path()
  await encodeRecording(source, path.join(videos, `${name}.mp4`))
  await video.delete()
  await rmdir(path.dirname(source))
}

async function verifyNamedReads(ctx) {
  const started = new Date().toISOString()
  const created = []
  const ownedId = 'timeline-demo-file-00000'
  const foreignId = 'timeline-demo-other-account-file'
  try {
    for (const scope of ['files:read', 'files:upload']) {
      const response = await ctx.request.post(origin + '/api/integrations', {
        headers: { Origin: origin },
        data: {
          action: 'create-token',
          name: `Timeline browser verification ${scope}`,
          scopes: [scope],
        },
      })
      assert.equal(response.status(), 200, 'Create disposable named token')
      created.push(await response.json())
    }
    const [reader, uploader] = created
    for (const endpoint of ['/api/files', '/api/files/timeline']) {
      const url = new URL(endpoint, origin)
      url.searchParams.set('ids', `${ownedId},${foreignId}`)
      if (endpoint === '/api/files') url.searchParams.set('limit', '100')
      else url.searchParams.set('timezone', 'UTC')
      const response = await fetch(url, {
        headers: { Authorization: `Bearer ${reader.secret}` },
      })
      assert.equal(response.status, 200, 'Named read scope permits metadata')
      const result = await response.json()
      if (endpoint === '/api/files')
        assert.deepEqual(
          result.data.map((file) => file.id),
          [ownedId]
        )
      else assert.equal(result.data.total, 1)
      const denied = await fetch(url, {
        headers: { Authorization: `Bearer ${uploader.secret}` },
      })
      assert.equal(denied.status, 401, 'Upload-only scope cannot read metadata')
    }
    const { stdout } = await execFileAsync(
      process.execPath,
      ['examples/integrations.mjs', 'files', ownedId, foreignId],
      { env: { ...process.env, FLARE_URL: origin, FLARE_TOKEN: reader.secret } }
    )
    assert.deepEqual(
      JSON.parse(stdout).data.map((file) => file.id),
      [ownedId]
    )
    const audit = await ctx.request.get(
      origin +
        '/api/audit?' +
        new URLSearchParams({ action: 'http.get', from: started, limit: '100' })
    )
    assert.equal(audit.status(), 200)
    const { events } = await audit.json()
    for (const route of ['/api/files', '/api/files/timeline']) {
      assert.ok(
        events.some(
          (event) =>
            event.route === route &&
            event.actorId === 'timeline-demo-alex' &&
            event.details.tokenId === reader.token.id &&
            event.outcome === 'success'
        ),
        `Named read is attributed to its owner and token at ${route}`
      )
      assert.ok(
        events.some(
          (event) =>
            event.route === route &&
            event.actorId === null &&
            event.outcome === 'denied'
        ),
        `Rejected read scope is audited at ${route}`
      )
    }
    assert.ok(!JSON.stringify(events).includes(reader.secret))
    assert.ok(!JSON.stringify(events).includes(uploader.secret))
    passed(
      'Named-token selected-ID reads and the example client enforce ownership/scope and audit the owner/token without credentials'
    )
  } finally {
    for (const entry of created) {
      const response = await ctx.request.post(origin + '/api/integrations', {
        headers: { Origin: origin },
        data: { action: 'revoke-token', id: entry.token.id },
      })
      assert.equal(response.status(), 200, 'Revoke disposable named token')
    }
  }
}

async function main() {
  if (videos) {
    await checkRecordingEncoder()
    await mkdir(videos, { recursive: true })
  }
  const browser = await chromium.launch({ headless: true })
  let page
  try {
    const login = await context(browser)
    page = login.page
    await page.goto(origin + '/auth/login?local=1')
    await page
      .getByLabel('Email address', { exact: true })
      .fill('timeline-demo-alex@example.test')
    await page
      .getByLabel('Password', { exact: true })
      .fill('Timeline-demo-only-2026!')
    await page.getByRole('button', { name: 'Sign in', exact: true }).click()
    await page.waitForURL('**/dashboard')
    await ready(page)
    await verifyGlobalSearch(page)
    const storageState = await login.ctx.storageState()
    await login.ctx.close()

    const desktop = await context(browser, storageState, false, true)
    page = desktop.page
    const errors = []
    const fileRequests = []
    page.on('pageerror', (error) => errors.push(error.message))
    page.on('request', (request) => {
      const url = new URL(request.url())
      if (url.pathname === '/api/files') fileRequests.push(url.search)
    })
    await page.goto(origin + '/dashboard')
    await ready(page)
    await expect(
      page
        .getByText('12,000 files', { exact: true })
        .locator('visible=true')
        .first()
    ).toBeVisible()
    await sample(page, 'desktop-newest')
    await screenshot(page, 'library-desktop')
    await pause(page, 1800)
    const rail = await dateSlider(page)
    await page.mouse.move(800, 700)
    await page.mouse.wheel(0, 1100)
    await ready(page)
    await pause(page, 1200)
    const railBox = await rail.boundingBox()
    await page.mouse.move(railBox.x + railBox.width / 2, railBox.y + 18)
    await page.mouse.down()
    await page.mouse.move(
      railBox.x + railBox.width / 2,
      railBox.y + railBox.height * 0.55,
      { steps: 20 }
    )
    await page.mouse.up()
    await ready(page)
    await sample(page, 'desktop-pointer-scrub')
    await pause(page, 1500)
    const beforeJump = fileRequests.length
    await rail.press('End')
    await expect(page.locator('[data-file-index="11999"]')).toBeAttached()
    await ready(page)
    await expect(rail).toHaveAttribute('aria-valuetext', 'July 2018')
    await sample(page, 'desktop-oldest-jump')
    evidence.deepJumpFileRequests = fileRequests.length - beforeJump
    assert.ok(
      evidence.deepJumpFileRequests <= 6,
      'A date jump must not fetch intervening pages'
    )
    await screenshot(page, 'library-date-jump')
    await pause(page, 2200)
    passed(
      'Date rail jumps directly from newest files to July 2018; mounted cards and requests stay bounded'
    )

    await top(page)
    await pause(page)
    await page
      .getByRole('button', { name: 'Select files', exact: true })
      .click()
    await page
      .getByRole('checkbox', { name: 'Select visible files', exact: true })
      .check()
    const selected = await page
      .getByText(/^\d+ selected · up to 100$/)
      .textContent()
    assert.match(selected, /^[1-9]\d* selected · up to 100$/)
    const retainedSelection = await page
      .locator('[data-file-index] input[type="checkbox"]:checked')
      .first()
      .evaluate((element) => ({
        index: element.closest('[data-file-index]').dataset.fileIndex,
        label: element.getAttribute('aria-label'),
      }))
    for (let step = 0; step < 4; step++) {
      await page.mouse.wheel(0, 600)
      await page.waitForTimeout(200)
    }
    await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(2300)
    await ready(page)
    await expect(
      page.locator(`[data-file-index="${retainedSelection.index}"]`)
    ).toHaveCount(0)
    await expect(page.getByText(selected, { exact: true })).toBeInViewport()
    await screenshot(page, 'library-selection')
    await pause(page, 2000)
    await top(page)
    await expect(
      page.getByRole('checkbox', {
        name: retainedSelection.label,
        exact: true,
      })
    ).toBeChecked()
    await pause(page, 800)
    await page.getByRole('button', { name: 'Done', exact: true }).click()
    passed(
      'Selecting visible cards survives scrolling and unmounting; Done clears selection'
    )

    await top(page)
    await page
      .getByRole('combobox', { name: 'Search your files' })
      .fill('Northern lights')
    await expect(
      page
        .getByText('1,000 files', { exact: true })
        .locator('visible=true')
        .first()
    ).toBeVisible()
    await ready(page)
    const names = await page
      .locator('[data-file-index] a[aria-label^="Open "]')
      .allTextContents()
    assert.ok(names.length > 0)
    await expect(
      page.locator('[data-file-index] a[aria-label^="Open "]').first()
    ).toHaveAttribute('aria-label', /Northern lights/)
    await pause(page, 2200)
    await page
      .getByRole('button', { name: 'Clear search', exact: true })
      .click()
    await expect(
      page
        .getByText('12,000 files', { exact: true })
        .locator('visible=true')
        .first()
    ).toBeVisible()
    await ready(page)
    await expect(
      page.getByRole('link', {
        name: 'Open Alpine morning 00001.webp',
        exact: true,
      })
    ).toBeVisible()
    await pause(page, 1500)
    passed(
      'Searching all account files resets position and returns the correct total'
    )

    const video = page.video()
    await desktop.ctx.close()
    if (videos) {
      await saveRecording(video, 'timeline-scroll')
    }

    const phone = await context(browser, storageState, true)
    page = phone.page
    await page.goto(origin + '/dashboard')
    await ready(page)
    await sample(page, 'mobile-newest')
    const phoneMenu = page.getByRole('button', {
      name: 'Manage Alpine morning 00001.webp',
      exact: true,
    })
    await phoneMenu.scrollIntoViewIfNeeded()
    const phoneMenuBox = await phoneMenu.boundingBox()
    assert.equal(
      await page.locator('[role="slider"]').isVisible(),
      false,
      'No fixed rail covers phone cards'
    )
    await phoneMenu.click({
      position: { x: phoneMenuBox.width - 3, y: phoneMenuBox.height / 2 },
    })
    await expect(page.getByRole('menu')).toBeVisible()
    await page.keyboard.press('Escape')
    await top(page)
    await screenshot(page, 'library-mobile')
    await (await dateSlider(page)).press('End')
    await expect(page.locator('[data-file-index="11999"]')).toBeAttached()
    await ready(page)
    await sample(page, 'mobile-oldest-jump')
    const phoneAnchor = await firstVisibleIndex(page)
    await page.keyboard.press('Escape')
    await page.setViewportSize({ width: 1440, height: 1000 })
    await columns(page, 4)
    await expect(await dateSlider(page)).toHaveAttribute(
      'aria-valuetext',
      'July 2018'
    )
    await ready(page)
    await expect(
      page.locator(`[data-file-index="${phoneAnchor}"]`)
    ).toBeInViewport()
    await sample(page, 'resized-desktop-oldest')
    // Check the middle of history: near the bottom, native scroll clamping
    // could conceal a lost width-only anchor while still showing the oldest.
    const wideRail = await dateSlider(page)
    const wideRailBox = await wideRail.boundingBox()
    await page.mouse.click(
      wideRailBox.x + wideRailBox.width / 2,
      wideRailBox.y + wideRailBox.height / 2
    )
    await expect(page.locator('[data-file-index="6000"]')).toBeAttached()
    await ready(page)
    const monthBeforeResize = await wideRail.getAttribute('aria-valuetext')
    const wideAnchor = await firstVisibleIndex(page)
    const libraryList = page.getByRole('list', {
      name: 'Your files',
      exact: true,
    })
    const widthBeforeResize = (await libraryList.boundingBox()).width
    await page.setViewportSize({ width: 1320, height: 1000 })
    await columns(page, 4)
    await expect
      .poll(async () =>
        Math.abs((await libraryList.boundingBox()).width - widthBeforeResize)
      )
      .toBeLessThan(1)
    await ready(page)
    await expect(
      page.locator(`[data-file-index="${wideAnchor}"]`)
    ).toBeInViewport()
    await expect(await dateSlider(page)).toHaveAttribute(
      'aria-valuetext',
      monthBeforeResize
    )
    await sample(page, 'resized-shared-max-width-middle')
    await wideRail.press('End')
    await expect(page.locator('[data-file-index="11999"]')).toBeAttached()
    await expect(wideRail).toHaveAttribute('aria-valuetext', 'July 2018')
    await ready(page)
    const desktopAnchor = await firstVisibleIndex(page)
    await page.setViewportSize({ width: 390, height: 844 })
    await columns(page, 2)
    await expect(await dateSlider(page)).toHaveAttribute(
      'aria-valuetext',
      'July 2018'
    )
    await ready(page)
    await expect(
      page.locator(`[data-file-index="${desktopAnchor}"]`)
    ).toBeInViewport()
    await sample(page, 'resized-mobile-oldest')
    for (let attempt = 0; attempt < 2; attempt++) {
      await top(page)
      await (await dateSlider(page)).press('End')
      await expect(page.locator('[data-file-index="11999"]')).toBeAttached()
      await ready(page)
    }
    await top(page)
    await expect(await dateSlider(page)).toHaveAttribute(
      'aria-valuetext',
      'October 2026'
    )
    const phoneRail = await dateSlider(page)
    await phoneRail.fill('3986')
    await expect(page.locator('[data-file-index="7970"]')).toBeAttached()
    await ready(page)
    await expect(phoneRail).toBeInViewport()
    await page.keyboard.press('Escape')
    await page.mouse.wheel(0, 900)
    await ready(page)
    await top(page)
    passed(
      'Two-column mobile date dialog jumps and remains on screen; scrolling returns to newest'
    )
    await phone.ctx.close()
    passed(
      '390px mobile library and date jump fit the viewport; desktop/mobile resizing preserves the historical month and Home returns to newest'
    )

    const details = await context(browser, storageState)
    page = details.page
    page.on('pageerror', (error) => errors.push(error.message))
    await page.goto(origin + '/dashboard')
    await ready(page)
    await page
      .getByRole('button', { name: 'Select files', exact: true })
      .click()
    await page
      .getByRole('checkbox', { name: 'Select visible files', exact: true })
      .check()
    const archiveSelection = await page
      .locator('[data-file-index] input[type="checkbox"]:checked')
      .evaluateAll((elements) =>
        elements.map((element) => element.getAttribute('aria-label').slice(7))
      )
    await (await dateSlider(page)).press('End')
    await ready(page)
    await page
      .getByRole('button', { name: 'Create archive', exact: true })
      .click()
    const archiveDialog = page.getByRole('dialog', { name: 'Create archive' })
    await archiveDialog
      .getByText(`Selected files (${archiveSelection.length})`, { exact: true })
      .click()
    const archiveFiles = archiveDialog.getByRole('list', {
      name: 'Selected archive files',
    })
    await expect(archiveFiles.locator('li')).toHaveCount(
      archiveSelection.length
    )
    for (const name of archiveSelection)
      await expect(archiveFiles).toContainText(name)
    await archiveDialog
      .getByRole('button', { name: 'Cancel', exact: true })
      .click()
    await expect(
      page.getByText(`${archiveSelection.length} selected · up to 100`, {
        exact: true,
      })
    ).toBeVisible()
    await page.getByRole('button', { name: 'Done', exact: true }).click()
    passed('Create archive retains every selected file after its card unmounts')

    await top(page)
    await page
      .getByRole('button', { name: 'Select files', exact: true })
      .click()
    await page
      .getByRole('checkbox', {
        name: 'Select Alpine morning 00001.webp',
        exact: true,
      })
      .check()
    // A real API client changes membership while the browser retains its selection.
    const removed = await details.ctx.request.patch(
      origin + '/api/files/tags',
      {
        headers: { Origin: origin },
        data: {
          fileIds: ['timeline-demo-file-00000'],
          tagId: 'timeline-demo-favorites',
          action: 'remove',
        },
      }
    )
    assert.equal(removed.status(), 200)
    await page
      .getByRole('button', { name: 'Refresh files', exact: true })
      .click()
    await ready(page)
    await expect(
      page.locator('[data-file-index="0"]').getByRole('button', {
        name: 'Show files tagged Favorites',
        exact: true,
      })
    ).toHaveCount(0)
    await (await dateSlider(page)).press('End')
    await ready(page)
    await expect(page.locator('[data-file-index="0"]')).toHaveCount(0)
    await page.getByRole('button', { name: 'Edit tags', exact: true }).click()
    const tagDialog = page.getByRole('dialog', {
      name: 'Edit tags',
      exact: true,
    })
    const favorite = tagDialog.getByRole('checkbox', {
      name: 'Favorites',
      exact: true,
    })
    await expect(favorite).toHaveAttribute('aria-checked', 'false')
    await screenshot(page, 'library-refreshed-tags')
    const tagRequest = page.waitForRequest(
      (request) =>
        new URL(request.url()).pathname === '/api/files/tags' &&
        request.method() === 'PATCH'
    )
    await favorite.click()
    assert.equal((await tagRequest).postDataJSON().action, 'add')
    await expect(favorite).toHaveAttribute('aria-checked', 'true')
    const current = await details.ctx.request.get(
      origin + '/api/files?ids=timeline-demo-file-00000&limit=100'
    )
    assert.equal(current.status(), 200)
    assert.ok(
      (await current.json()).data[0].tags.some(
        (tag) => tag.id === 'timeline-demo-favorites'
      )
    )
    await tagDialog.getByRole('button', { name: 'Done', exact: true }).click()
    await page.getByRole('button', { name: 'Done', exact: true }).click()
    passed(
      'Bulk tags refresh offscreen selections after a real external removal and submit add for the unchecked tag'
    )
    await verifyNamedReads(details.ctx)
    await top(page)
    await page
      .getByRole('link', {
        name: 'Open Alpine morning 00001.webp',
        exact: true,
      })
      .click()
    await expect(page.getByRole('dialog')).toBeVisible()
    await expect(page.getByRole('dialog').getByRole('img')).toBeVisible()
    await screenshot(page, 'library-image-viewer')
    await page.keyboard.press('ArrowRight')
    await expect(page.getByRole('dialog')).toContainText(
      'Pacific coast 00002.webp'
    )
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog')).not.toBeVisible()
    passed(
      'Image preview opens from the virtual grid, navigates to the next image, and closes normally'
    )

    await verifyArchiveSelection(page)

    await chooseInSortMenu(page, 'Month')
    await expect(
      page.getByRole('heading', { name: 'October 2026 4' })
    ).toBeVisible()
    await chooseInSortMenu(page, 'Largest first')
    await expect(
      page.getByRole('slider', { name: 'Browse files by date' })
    ).toHaveCount(0)
    await sample(page, 'largest-sort')
    await resetOrder(page)
    const folderDisclosure = page
      .getByRole('navigation', { name: 'File library', exact: true })
      .getByRole('button', { name: /^Folders \d+$/ })
    await expect(folderDisclosure).toHaveAttribute('aria-expanded', 'false')
    await folderDisclosure.click()
    await expect(folderDisclosure).toHaveAttribute('aria-expanded', 'true')
    const folderDirectory = page.getByRole('region', {
      name: 'Folders',
      exact: true,
    })
    assert.equal(
      await folderDirectory.evaluate(
        (element) => element.scrollHeight > element.clientHeight
      ),
      false,
      'The single-folder fixture has no internal overflow'
    )
    const directoryBox = await folderDirectory.boundingBox()
    await page.mouse.move(
      directoryBox.x + directoryBox.width / 2,
      directoryBox.y + directoryBox.height / 2
    )
    await page.mouse.wheel(0, 500)
    await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(200)
    passed(
      'A non-overflowing folder directory chains wheel scrolling into the file library'
    )
    await page
      .getByRole('region', { name: 'Folders', exact: true })
      .getByRole('button', { name: 'Open folder Travel journal', exact: true })
      .click()
    await expect(
      page
        .getByText('1,714 files', { exact: true })
        .locator('visible=true')
        .first()
    ).toBeVisible()
    await ready(page)
    // Cards inside a folder do not repeat the folder being viewed.
    await expect(
      page.locator('[data-file-index]').getByRole('button', {
        name: 'Open folder Travel journal',
        exact: true,
      })
    ).toHaveCount(0)
    await sample(page, 'folder-travel-journal')
    await page.getByRole('button', { name: 'All files', exact: true }).click()
    await expect(
      page
        .getByText('12,000 files', { exact: true })
        .locator('visible=true')
        .first()
    ).toBeVisible()
    await ready(page)
    await page
      .getByRole('combobox', { name: 'Search your files' })
      .fill('No matching timeline demo file')
    await expect(
      page.getByRole('heading', {
        name: 'No files match your search',
        exact: true,
      })
    ).toBeVisible()
    await expect(
      page.getByRole('button', { name: 'Select files', exact: true })
    ).toBeDisabled()
    await page
      .getByRole('button', { name: 'Clear search', exact: true })
      .click()
    await ready(page)
    passed(
      'Month grouping, alternate sort without the date rail, folder filtering, empty results, and reset work against the real account'
    )

    await page.goto(origin + '/dashboard?page=250')
    await expect(page.locator('[data-file-index="5976"]')).toBeAttached()
    await ready(page)
    await sample(page, 'legacy-page-250')
    await top(page)
    await chooseInSortMenu(page, 'Oldest first')
    await expect(await dateSlider(page)).toHaveAttribute(
      'aria-valuetext',
      'July 2018'
    )
    await chooseInSortMenu(page, 'Week')
    await expect(page.locator('[data-row] h2').first()).toContainText('Week of')
    await resetOrder(page)
    await page
      .getByRole('button', { name: 'Select files', exact: true })
      .click()
    await page
      .getByRole('checkbox', { name: 'Select visible files', exact: true })
      .check()
    await page
      .getByRole('combobox', { name: 'Search your files' })
      .fill('Northern lights')
    await expect(
      page.getByText('0 selected · up to 100', { exact: true })
    ).toBeVisible()
    await page.getByRole('button', { name: 'Done', exact: true }).click()
    await page
      .getByRole('button', { name: 'Clear search', exact: true })
      .click()
    await ready(page)
    passed(
      'Old page links restore the corresponding file; oldest/week order works and changing filters clears selection'
    )

    let failedOnce = false
    await page.route('**/api/files?**', async (route) => {
      const url = new URL(route.request().url())
      if (
        !failedOnce &&
        url.searchParams.get('dateFrom')?.startsWith('2018-07')
      ) {
        failedOnce = true
        await route.abort('failed')
      } else await route.continue()
    })
    await (await dateSlider(page)).press('End')
    await expect(
      page.getByText('Couldn’t load these files.', { exact: true })
    ).toBeVisible()
    // The failed rows keep their loading placeholders until Retry.
    const placeholders = await cardHeights(
      page,
      '[data-file-index] > [aria-hidden="true"]'
    )
    assert.equal(
      placeholders.length,
      1,
      `Loading placeholders share one height (${placeholders.join(', ')})`
    )
    await page.getByRole('button', { name: 'Retry', exact: true }).click()
    await ready(page)
    await expect(
      page.locator('[data-file-index="11999"] a[aria-label^="Open "]')
    ).toBeAttached()
    assert.deepEqual(
      await cardHeights(page),
      placeholders,
      'Loaded cards replace their placeholders without changing height'
    )
    await page.unroute('**/api/files?**')
    assert.equal(failedOnce, true)
    passed(
      'An intentionally aborted historical request exposes Retry; Retry loads the real files without losing position'
    )
    await page
      .getByRole('link', { name: 'Ocean air 12000.webp', exact: true })
      .click()
    await page.waitForURL('**/timeline-demo-alex/timeline-demo-file-11999.webp')
    await page.goBack()
    await ready(page)
    await expect(await dateSlider(page)).toHaveAttribute(
      'aria-valuetext',
      'July 2018'
    )
    passed(
      'Opening a historical filename and using Back restores the same part of the library'
    )
    await top(page)
    await page.setViewportSize({ width: 1280, height: 900 })
    const desktopMenu = page.getByRole('button', {
      name: 'Manage Northern lights 00004.webp',
      exact: true,
    })
    await desktopMenu.scrollIntoViewIfNeeded()
    const desktopMenuBox = await desktopMenu.boundingBox()
    // At this width date navigation is an explicit dialog, with no fixed
    // rail covering card menus. Its geometry is covered by verify-gallery-layout.
    await desktopMenu.click({
      position: { x: desktopMenuBox.width - 3, y: desktopMenuBox.height / 2 },
    })
    await expect(page.getByRole('menu')).toBeVisible()
    await page.keyboard.press('Escape')
    await top(page)
    await clearPointer(page)
    await page.addScriptTag({
      path: path.join(
        __dirname,
        '../../docs/site/node_modules/axe-core/axe.min.js'
      ),
    })
    await (await dateSlider(page)).focus()
    const accessibility = await page.evaluate(async () => {
      const result = await window.axe.run(document, {
        runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa'] },
      })
      return result.violations.map(({ id, impact, nodes }) => ({
        id,
        impact,
        targets: nodes.map(({ target }) => target),
      }))
    })
    evidence.accessibility = { desktop: accessibility }
    assert.deepEqual(
      accessibility.filter(({ impact }) =>
        ['serious', 'critical'].includes(impact)
      ),
      [],
      'No serious or critical accessibility violations'
    )
    await page.setViewportSize({ width: 390, height: 844 })
    await ready(page)
    await verifyArchiveSelection(page)
    await clearPointer(page)
    await (await dateSlider(page)).focus()
    const mobileAccessibility = await page.evaluate(async () => {
      const result = await window.axe.run(document, {
        runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa'] },
      })
      return result.violations.map(({ id, impact, nodes }) => ({
        id,
        impact,
        targets: nodes.map(({ target }) => target),
      }))
    })
    evidence.accessibility.mobile = mobileAccessibility
    assert.deepEqual(
      mobileAccessibility.filter(({ impact }) =>
        ['serious', 'critical'].includes(impact)
      ),
      [],
      'No serious or critical mobile accessibility violations with the date rail focused'
    )
    await details.ctx.close()

    if (videos) {
      const mobileDemo = await context(browser, storageState, true, true)
      page = mobileDemo.page
      await page.goto(origin + '/dashboard')
      await ready(page)
      const demoRail = await dateSlider(page)
      await demoRail.hover()
      await pause(page, 3000)
      await page.mouse.move(180, 650)
      await page.mouse.wheel(0, 900)
      await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(800)
      await ready(page)
      await demoRail.hover()
      await pause(page, 3000)
      await demoRail.press('End')
      await expect(page.locator('[data-file-index="11999"]')).toBeAttached()
      await ready(page)
      await demoRail.evaluate((element) => element.blur())
      await demoRail.hover()
      await pause(page, 4000)
      await top(page)
      // Going back to the top can close the phone's date dialog; open it again.
      const topRail = await dateSlider(page)
      await topRail.evaluate((element) => element.blur())
      await topRail.hover()
      await pause(page, 3000)
      const mobileVideo = page.video()
      await mobileDemo.ctx.close()
      await saveRecording(mobileVideo, 'timeline-mobile')
    }
    assert.deepEqual(errors, [], 'No browser JavaScript errors')
    if (process.env.FLARE_TIMELINE_RESULTS) {
      await writeFile(
        process.env.FLARE_TIMELINE_RESULTS,
        JSON.stringify({ results, ...evidence }, null, 2) + '\n'
      )
    }
    console.log(JSON.stringify(evidence, null, 2))
  } catch (error) {
    if (page && !page.isClosed()) {
      console.error(
        'Browser failure state:',
        await page
          .evaluate(() => ({
            url: location.pathname + location.search,
            scrollY,
            date: document
              .querySelector('[role="slider"]')
              ?.getAttribute('aria-valuetext'),
            railPosition: document
              .querySelector('[role="slider"]')
              ?.getAttribute('aria-valuenow'),
            listHeight: document.querySelector(
              '[role="list"][aria-label="Your files"]'
            )?.style.height,
            indices: [...document.querySelectorAll('[data-file-index]')].map(
              (element) => element.dataset.fileIndex
            ),
          }))
          .catch(() => null)
      )
      await page
        .screenshot({ path: '/tmp/flare-timeline-browser-failure.png' })
        .catch(() => {})
    }
    throw error
  } finally {
    await browser.close()
  }
}
main().catch((error) => {
  console.error(error.stack)
  process.exitCode = 1
})
