// The flows that must always work, in a real browser, at desktop and phone
// size: `node .agents/skills/verify/flare.mjs core` runs it against the
// instance `up` started.
//
// Desktop is the administrator and the phone an ordinary member, so every
// flow runs for both. A third, signed-out visitor opens what they share.
// Labels come from the interface: when one changes on purpose, change it here.
import { execFileSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'

import playwright from '../../../docs/site/node_modules/@playwright/test/index.js'

const { values: options, positionals } = parseArgs({
  allowPositionals: true,
  options: { browser: { type: 'string', default: 'chromium' } },
})
const [origin, stateDir] = positionals
const root = path.resolve(import.meta.dirname, '../../..')
const samples = path.join(root, 'scripts/docker/verify/samples')
const shots = path.join(root, 'tmp/verify', options.browser)
const expect = playwright.expect.configure({ timeout: 15_000 })
const PASSWORD = 'Verify-demo-only-2026!'
const people = {
  desktop: { email: 'admin@verify.test', name: 'Alex Admin' },
  phone: { email: 'member@verify.test', name: 'Sam Member' },
}
/** So a second run on the same instance doesn't meet its own files. */
const run = randomBytes(3).toString('hex')
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex')

// Both Chromium contexts use the same clipboard. Keep each click and read
// together while the rest of the two visits runs in parallel.
let clipboard = Promise.resolve()
function checkCopy(page, expected) {
  const check = clipboard.then(async () => {
    await page.getByRole('button', { name: 'Copy link' }).click()
    if (options.browser === 'chromium')
      await expect
        .poll(() => page.evaluate(() => navigator.clipboard.readText()))
        .toBe(expected)
  })
  clipboard = check.catch(() => {})
  return check
}

const results = []
async function check(size, name, pages, body) {
  const label = `${size} ${name}`
  const began = performance.now()
  try {
    await body()
    results.push([label, 'ok'])
    console.log(
      `ok    ${label} (${((performance.now() - began) / 1000).toFixed(1)} s)`
    )
  } catch (error) {
    results.push([label, 'FAIL'])
    const shot = path.join(shots, `FAIL-${size}-${name.replace(/\W+/g, '-')}`)
    await Promise.all(
      pages.map((page, index) =>
        page
          .screenshot({ path: `${shot}${index ? '-visitor' : ''}.png` })
          .catch(() => {})
      )
    )
    const said = error.message.replace(/\u001b\[\d+m/g, '').trim()
    console.log(
      `FAIL  ${label}\n      ${said.split('\n').slice(0, 8).join('\n      ')}\n      ${shot}.png`
    )
  }
}

fs.rmSync(shots, { recursive: true, force: true })
fs.mkdirSync(shots, { recursive: true })
// Downloads the browser unless this version is there already. Without
// --no-remove it would delete the ones other checkouts use.
execFileSync(
  process.execPath,
  [
    path.join(root, 'docs/site/node_modules/playwright/cli.js'),
    ...['install', '--no-remove', '--only-shell', options.browser],
  ],
  { stdio: 'inherit' }
)
const browser = await playwright[options.browser].launch()

/** A page that reports what goes wrong in it. */
async function open(size) {
  const context = await browser.newContext({
    ...(size === 'phone'
      ? { viewport: { width: 390, height: 844 }, hasTouch: true }
      : { viewport: { width: 1440, height: 900 } }),
    ...(size === 'phone' &&
      options.browser !== 'firefox' && { isMobile: true }),
    ...(options.browser === 'chromium' && {
      permissions: ['clipboard-read', 'clipboard-write'],
    }),
  })
  const page = await context.newPage()
  page.setDefaultTimeout(10_000)
  const problems = []
  page.on('pageerror', (error) => problems.push(`page error: ${error.message}`))
  page.on('console', (message) => {
    // Answers are judged below, where their status is known.
    if (
      message.type() === 'error' &&
      !/Failed to load resource/.test(message.text())
    )
      problems.push(`console: ${message.text().slice(0, 300)}`)
  })
  page.on('response', (response) => {
    const { pathname } = new URL(response.url())
    if (
      response.status() >= 500 ||
      (response.status() >= 400 && pathname.startsWith('/assets/'))
    )
      problems.push(`${response.status()} ${pathname}`)
  })
  return { context, page, problems }
}

const go = (page, to) => page.goto(origin + to)
/** Photographs a page once it has settled, and fails if it scrolls sideways. */
async function look(page, size, name) {
  await page.waitForLoadState('networkidle')
  await page.screenshot({
    path: path.join(shots, `${size}-${name}.png`),
    animations: 'disabled',
  })
  const { wide, view } = await page.evaluate(() => ({
    wide: document.documentElement.scrollWidth,
    view: innerWidth,
  }))
  expect(wide, `${name} scrolls sideways`).toBeLessThanOrEqual(view)
}
/** That a picture was drawn: a broken one is visible too, with its alt text. */
async function drawn(image) {
  await image.scrollIntoViewIfNeeded()
  await expect
    .poll(() => image.evaluate((node) => node.complete && node.naturalWidth), {
      message: 'the picture was never drawn',
      timeout: 15_000,
    })
    .toBeGreaterThan(0)
}
/** That the browser took a copy of about the size the card shows it in. */
async function fits(image) {
  const { asked, needed } = await image.evaluate((node) => ({
    asked: Number(new URL(node.currentSrc).searchParams.get('w')),
    // A 16:9 picture cropped to the card's 4:3 needs a third more width.
    needed: (node.clientWidth * devicePixelRatio * 4) / 3,
  }))
  expect(asked, 'the card asked for a blurry copy').toBeGreaterThan(
    needed * 0.8
  )
  // Chromium takes a larger copy when it has one from another page.
  expect(asked, 'the card asked for a needlessly large copy').toBeLessThan(
    needed * 2
  )
}

async function setUp() {
  const { context, page, problems } = await open('desktop')
  await go(page, '/')
  await page.waitForLoadState('networkidle')
  if (!page.url().endsWith('/setup')) {
    results.push(['setup', 'not run'])
    console.log(
      '----  setup: not run, this instance is set up (`down`, then `up`, for a new one)'
    )
    return context.close()
  }
  await check('desktop', 'setup', [page], async () => {
    await page.getByLabel('Username').fill(people.desktop.name)
    await page.getByLabel('Email address').fill(people.desktop.email)
    await page.getByLabel('Password').fill(PASSWORD)
    await look(page, 'desktop', 'setup')
    await page.getByRole('button', { name: 'Continue' }).click()
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(
      /where uploads are stored/
    )
    await page.getByRole('button', { name: 'Continue' }).click()
    await page.getByRole('button', { name: 'Create my instance' }).click()
    await page.getByRole('link', { name: 'Go to your files' }).click()
    await expect(
      page.getByRole('heading', { name: 'Your files' })
    ).toBeVisible()
    // It once went back to setup a moment later.
    await page.waitForLoadState('networkidle')
    expect(new URL(page.url()).pathname).toBe('/dashboard')
    expect(problems).toEqual([])
  })
  await context.close()
}

/** The phone's account, made over the API. */
async function addMember() {
  const admin = await browser.newContext({ extraHTTPHeaders: { origin } })
  await apiSignIn(admin.request, people.desktop.email)
  const made = await admin.request.post(`${origin}/api/users`, {
    data: { ...people.phone, password: PASSWORD },
  })
  if (!made.ok() && !/exist|taken|use/i.test(await made.text()))
    throw new Error(`no member: ${made.status()} ${await made.text()}`)
  await admin.close()
}
async function apiSignIn(request, email) {
  const { csrfToken } = await (
    await request.get(`${origin}/api/auth/csrf`)
  ).json()
  await request.post(`${origin}/api/auth/callback/credentials`, {
    form: { csrfToken, json: 'true', email, password: PASSWORD },
  })
  const session = await (await request.get(`${origin}/api/auth/session`)).json()
  if (session?.user?.email !== email)
    throw new Error(`${email} could not sign in`)
}

async function walk(size) {
  const { email } = people[size]
  const [{ context, page, problems }, visitor] = await Promise.all([
    open(size),
    open(size),
  ])
  const step = (name, body) => check(size, name, [page, visitor.page], body)
  const api = context.request
  const picture = `scene-${size}-${run}.png`
  const video = `clip-${size}-${run}.mp4`
  const large = `large-${size}-${run}.bin`
  const content = {
    [picture]: fs.readFileSync(path.join(samples, 'scene.png')),
    [video]: fs.readFileSync(path.join(samples, 'h264.mp4')),
    // Over 10 MiB the client sends parts.
    [large]: randomBytes(11 * 1024 * 1024 + 7),
  }
  const stored = {}
  const card = (name) =>
    page
      .getByRole('list', { name: 'Your files' })
      .getByRole('listitem')
      .filter({
        has: page.getByRole('link', { name: `Open ${name}` }),
      })
  const panel = page.getByRole('dialog', { name: picture })
  /** Asks for the picture at each of its addresses, which share little code. */
  async function answers(request, status, when) {
    const { urlPath, id } = stored[picture]
    const addresses = [
      urlPath,
      `${urlPath}/raw`,
      `/api/files${urlPath}`,
      `/api/files/${id}/download`,
      `/api/files/${id}/thumbnail?w=256`,
    ]
    const ask = async (address) => {
      const answer = await request.get(origin + address)
      expect(answer.status(), `${address} ${when}`).toBe(status)
      // A cache in front of Flare once kept a 404 after the file was public.
      if (status === 404)
        expect(
          answer.headers()['cache-control'],
          `Cache-Control of ${address} ${when}`
        ).toContain('no-store')
    }
    await Promise.all(addresses.map(ask))
  }

  await step('sign in', async () => {
    await go(page, '/dashboard')
    await page.getByLabel('Email address').fill(email)
    await page.getByLabel('Password', { exact: true }).fill('wrong-password')
    await page.getByRole('button', { name: 'Sign in', exact: true }).click()
    await expect(
      page.getByText(/invalid|incorrect|wrong/i).first()
    ).toBeVisible()
    await look(page, size, 'sign-in-refused')
    await page.getByLabel('Password', { exact: true }).fill(PASSWORD)
    await page.getByRole('button', { name: 'Sign in', exact: true }).click()
    await expect(
      page.getByRole('heading', { name: 'Your files' })
    ).toBeVisible()
    await context.storageState({ path: path.join(stateDir, `${size}.json`) })
  })

  await step('upload', async () => {
    const face = await api.post(`${origin}/api/profile/avatar`, {
      headers: { origin },
      multipart: {
        file: {
          name: 'face.png',
          mimeType: 'image/png',
          buffer: fs.readFileSync(path.join(samples, 'plain.png')),
        },
      },
    })
    expect(face.status(), await face.text()).toBe(200)
    await go(page, '/dashboard/upload')
    const chooser = page.waitForEvent('filechooser')
    await page.getByRole('button', { name: 'Choose files' }).click()
    await (
      await chooser
    ).setFiles(
      Object.entries(content).map(([name, buffer]) => ({
        name,
        mimeType:
          { png: 'image/png', mp4: 'video/mp4' }[name.split('.').pop()] ??
          'application/octet-stream',
        buffer,
      }))
    )
    await expect(
      page.getByRole('heading', { name: /3 files uploaded/ })
    ).toBeVisible({ timeout: 30_000 })
    await look(page, size, 'uploaded')
    const { data } = await (
      await api.get(`${origin}/api/files?search=${run}`)
    ).json()
    for (const file of data) stored[file.name] = file
    const compare = async ([name, bytes]) => {
      const raw = await visitor.context.request.get(
        `${origin}${stored[name].urlPath}/raw`
      )
      expect(raw.status(), name).toBe(200)
      expect(raw.headers()['content-length'], name).toBe(String(bytes.length))
      expect(sha(await raw.body()), `${name} came back changed`).toBe(
        sha(bytes)
      )
    }
    await Promise.all(Object.entries(content).map(compare))
  })

  await step('library', async () => {
    await go(page, '/dashboard')
    await drawn(card(picture).locator('img').first())
    await drawn(card(video).locator('img').first())
    await fits(card(picture).locator('img').first())
    await look(page, size, 'library')
  })

  await step('footer while a page loads', async () => {
    const footer = page.getByRole('contentinfo')
    let arrive
    const arrived = new Promise((resolve) => (arrive = resolve))
    await page.route(/\/assets\/dashboard-files-/, async (route) => {
      await arrived
      await route.continue()
    })
    try {
      await page.goto(`${origin}/dashboard`, { waitUntil: 'commit' })
      await expect(page.locator('[data-page-loading]')).toBeVisible()
      // It was in view under the placeholder, then jumped off screen.
      await expect(footer).toBeHidden()
    } finally {
      arrive()
    }
    await expect(card(picture)).toBeVisible()
    await expect(footer).toBeVisible()
  })

  await step('search', async () => {
    const find = page.getByRole('combobox', { name: 'Search your files' })
    await find.fill(picture)
    await find.press('Enter')
    await expect(card(picture)).toBeVisible()
    await expect(card(video)).toHaveCount(0)
    await look(page, size, 'search')
  })

  await step('share page', async () => {
    await go(visitor.page, stored[picture].urlPath)
    await expect(
      visitor.page.getByRole('heading', { name: picture })
    ).toBeVisible()
    await drawn(
      visitor.page.getByRole('main').getByRole('img', { name: picture })
    )
    // The uploader's picture, without the letter that stands in for it.
    const uploader = visitor.page.getByText('Uploaded by').locator('..')
    await drawn(uploader.locator('img').first())
    await expect(
      uploader.getByText(people[size].name[0], { exact: true })
    ).toBeHidden()
    await look(visitor.page, size, 'share')
    await checkCopy(visitor.page, origin + stored[picture].urlPath)
    // Text and video have pages of their own.
    await go(visitor.page, stored[video].urlPath)
    await expect(visitor.page.locator('video').first()).toBeVisible()
  })

  await step('private and public again', async () => {
    const other = await browser.newContext({ extraHTTPHeaders: { origin } })
    await apiSignIn(
      other.request,
      people[size === 'phone' ? 'desktop' : 'phone'].email
    )
    await go(page, `/dashboard?file=${stored[picture].id}`)
    const save = async (access, status) => {
      const saved = page.waitForResponse(
        (answer) =>
          answer.request().method() !== 'GET' &&
          answer.url().includes('/api/files/')
      )
      await panel.getByRole('radio', { name: access }).click()
      expect((await saved).ok(), `saving ${access}`).toBe(true)
      await answers(visitor.context.request, status, `when ${access}`)
      // Administrators may open every file, so only the member is refused.
      if (size === 'desktop')
        await answers(other.request, status, `for the member when ${access}`)
    }
    await save('Private', 404)
    await save('Public', 200)
    await look(page, size, 'file-panel')
    await other.close()
  })

  await step('paste', async () => {
    const name = `note-${size}-${run}.txt`
    const text = `Grüße 👋 from ${size}`
    await go(page, '/dashboard/paste')
    await page.getByLabel('Filename').fill(name)
    await page.getByRole('textbox', { name: 'Paste content' }).fill(text)
    await page.getByRole('button', { name: /Create paste/ }).click()
    const link = page.getByRole('link', { name: new RegExp(name) })
    await expect(link).toBeVisible()
    await look(page, size, 'paste')
    await visitor.page.goto(await link.getAttribute('href'))
    await expect(visitor.page.getByText(text)).toBeVisible()
  })

  await step('short link', async () => {
    const target = `https://example.com/${size}/${run}`
    await go(page, '/dashboard/urls')
    await page.getByLabel('Link to shorten').fill(target)
    await page.getByRole('button', { name: /Shorten/ }).click()
    const row = page.getByRole('listitem').filter({ hasText: `${size}/${run}` })
    const short = await row
      .getByRole('link', { name: /\/u\// })
      .getAttribute('href')
    const hop = await visitor.context.request.get(origin + short, {
      maxRedirects: 0,
    })
    expect(hop.headers().location).toBe(target)
    await expect(async () => {
      await page.reload()
      await expect(
        row.getByText(/^1\sclick/).filter({ visible: true })
      ).toBeVisible({ timeout: 2000 })
    }).toPass({ timeout: 15_000 })
    await look(page, size, 'links')
  })

  await step('save a setting', async () => {
    const name = `${people[size].name} ${run}`
    await go(page, '/dashboard/profile')
    await page.getByLabel('Username').fill(name)
    await page.getByRole('button', { name: 'Save changes' }).click()
    await expect(
      page.getByRole('button', { name: 'Save changes' })
    ).toBeDisabled()
    await page.reload()
    await expect(page.getByLabel('Username')).toHaveValue(name)
    await look(page, size, 'profile')
  })

  // Members can't open these pages.
  if (size === 'desktop')
    await step('footer while a list loads', async () => {
      const footer = page.getByRole('contentinfo')
      for (const list of ['audit', 'users', 'roles']) {
        let arrive
        const arrived = new Promise((resolve) => (arrive = resolve))
        await page.route(
          (url) => url.pathname === `/api/${list}`,
          async (route) => {
            await arrived
            await route.continue()
          }
        )
        try {
          await go(page, `/dashboard/${list}`)
          await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
          await expect(
            page.getByText(`Loading ${list === 'audit' ? 'activity' : list}…`)
          ).toBeVisible()
          // It was in view under the empty list, then jumped off screen.
          await expect(footer, list).toBeHidden()
        } finally {
          arrive()
        }
        await expect(footer, list).toBeVisible()
      }
    })

  await step('delete', async () => {
    await go(page, `/dashboard?file=${stored[picture].id}`)
    await panel.getByRole('button', { name: 'Delete', exact: true }).click()
    const question = page.getByRole('button', { name: 'Delete file' })
    await expect(question).toBeVisible()
    await look(page, size, 'delete')
    await question.click()
    await expect(panel).toBeHidden()
    await expect(card(video)).toBeVisible()
    await expect(card(picture)).toHaveCount(0)
    await answers(visitor.context.request, 404, 'once deleted')
  })

  await step('sign out', async () => {
    const copied = await context.storageState()
    await go(page, '/dashboard/profile')
    await page.getByRole('button', { name: 'Sign out' }).first().click()
    await page.waitForURL(/\/auth\/login|\/$/)
    await go(page, '/dashboard')
    await expect(page.getByLabel('Email address')).toBeVisible()
    // A copy of the session made before must not work either.
    const thief = await browser.newContext({ storageState: copied })
    expect((await thief.request.get(`${origin}/api/files`)).status()).toBe(401)
    await thief.close()
  })

  await step('no errors in the browser', async () => {
    expect([...problems, ...visitor.problems]).toEqual([])
  })
  // `sign out` ended the session `sign in` saved, so save one that works.
  const again = await browser.newContext({ extraHTTPHeaders: { origin } })
  await apiSignIn(again.request, email)
  await again.storageState({ path: path.join(stateDir, `${size}.json`) })
  await again.close()
  await context.close()
  await visitor.context.close()
}

try {
  await setUp()
  await addMember()
  await Promise.all(['desktop', 'phone'].map(walk))
} finally {
  await browser.close()
}
const count = (result) => results.filter(([, how]) => how === result).length
console.log(`
${count('ok')} passed, ${count('FAIL')} failed, ${count('not run')} not run, in ${options.browser}
Screenshots  ${shots}
Signed in    ${stateDir}/desktop.json (administrator), phone.json (member), password ${PASSWORD}`)
process.exit(count('FAIL') ? 1 : 0)
