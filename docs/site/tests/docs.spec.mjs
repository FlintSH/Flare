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

// The checks that visit every page are cut into parts, each its own test, so
// the workers share them. Together the parts still cover every page.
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

test('continuous library guide and its real recording are discoverable', async ({
  page,
}) => {
  await page.goto('./features.html')
  await page
    .locator('.vp-doc li')
    .getByRole('link', { name: 'Continuous file timeline', exact: true })
    .click()
  await expect(page).toHaveURL(/guide\/library\.html$/)
  await expect(page.locator('h2#scroll-through-your-library')).toBeVisible()
  for (const name of [
    'library-desktop',
    'library-date-jump',
    'after-390',
    'library-account-switch',
    'library-selection',
    'library-image-viewer',
  ]) {
    const screenshot = page.locator(
      `.screenshot-button img[src$="${name}.webp"]`
    )
    await screenshot.scrollIntoViewIfNeeded()
    await expect(screenshot).toBeVisible()
    await expect
      .poll(() => screenshot.evaluate((image) => image.naturalWidth))
      .toBeGreaterThan(0)
  }
  await page.getByRole('link', { name: 'recorded library walkthrough' }).click()
  await expect(page).toHaveURL(/demos\.html#browse-a-large-library$/)
  for (const name of ['timeline-scroll', 'timeline-mobile']) {
    const video = page.locator(`video[src$="${name}.mp4"]`)
    await expect(video).toHaveAttribute('preload', 'none')
    expect(await video.getAttribute('autoplay')).toBeNull()
    const duration = await video.evaluate(
      (element) =>
        new Promise((resolve, reject) => {
          const timeout = setTimeout(
            () => reject(new Error('Timeline recording metadata timed out')),
            10000
          )
          element.addEventListener(
            'loadedmetadata',
            () => {
              clearTimeout(timeout)
              resolve(element.duration)
            },
            { once: true }
          )
          element.addEventListener(
            'error',
            () => {
              clearTimeout(timeout)
              reject(new Error('Timeline recording failed to load'))
            },
            { once: true }
          )
          element.load()
        })
    )
    expect(duration).toBeGreaterThan(1)
    await video.evaluate((element) => element.play())
    await expect
      .poll(() => video.evaluate((element) => element.currentTime))
      .toBeGreaterThan(0)
    await video.evaluate((element) => element.pause())
  }
  await page.goto('./guide/tags.html#tag-several-files-together')
  const tagScreenshot = page.locator(
    '.screenshot-button img[src$="library-tags.webp"]'
  )
  await tagScreenshot.scrollIntoViewIfNeeded()
  await expect(tagScreenshot).toBeVisible()
  await expect
    .poll(() => tagScreenshot.evaluate((image) => image.naturalWidth))
    .toBeGreaterThan(0)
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

test('the page checks below cover every handbook page once', () => {
  expect(handbookPaths.length).toBeGreaterThan(SWEEP_PARTS)
  expect(sweepParts.flat().sort()).toEqual([...handbookPaths].sort())
})

for (const width of [390, 1440]) {
  for (const [part, paths] of sweepParts.entries()) {
    test(`pages fit the ${width}px viewport and load without browser errors (part ${part + 1} of ${SWEEP_PARTS})`, async ({
      page,
    }) => {
      test.setTimeout(180_000)
      await page.setViewportSize({ width, height: 900 })
      const errors = []
      page.on('pageerror', (error) => errors.push(error.message))
      page.on('response', (response) => {
        if (response.status() >= 400)
          errors.push(`${response.status()} ${response.url()}`)
      })
      for (const url of paths) {
        await page.goto(url)
        await page.waitForLoadState('networkidle')
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= window.innerWidth + 1
          ),
          url
        ).toBe(true)
        expect(await page.locator('h1').count(), url).toBe(1)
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
          url
        ).toBe(0)
      }
      expect(errors).toEqual([])
    })
  }
}

for (const theme of ['dark', 'light']) {
  for (const [part, paths] of sweepParts.entries()) {
    test(`${theme} theme has no detected WCAG accessibility violations (part ${part + 1} of ${SWEEP_PARTS})`, async ({
      page,
    }) => {
      test.setTimeout(180_000)
      await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: theme })
      await page.addInitScript(
        (value) => localStorage.setItem('vitepress-theme-appearance', value),
        theme
      )
      await page.setViewportSize({
        width: theme === 'dark' ? 1440 : 390,
        height: 900,
      })
      for (const path of paths) {
        await page.goto(path)
        await page.waitForLoadState('networkidle')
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
    })
  }
}

test('role recording loads without autoplay', async ({ page }) => {
  await page.goto('./demos.html')
  const video = page.locator('video[src$="roles-demo.mp4"]')
  await expect(video).toHaveAttribute('preload', 'none')
  expect(await video.getAttribute('autoplay')).toBeNull()
  const duration = await video.evaluate(
    (element) =>
      new Promise((resolve, reject) => {
        element.addEventListener(
          'loadedmetadata',
          () => resolve(element.duration),
          { once: true }
        )
        element.addEventListener(
          'error',
          () => reject(new Error('Role recording failed to load')),
          { once: true }
        )
        element.load()
      })
  )
  expect(duration).toBeGreaterThan(1)
})

test('security guide is discoverable and all three recordings load without autoplay', async ({
  page,
}) => {
  await page.goto('./features.html')
  await page
    .locator('.vp-doc li')
    .getByRole('link', { name: 'Passkeys', exact: true })
    .click()
  await expect(page).toHaveURL(/guide\/security\.html$/)
  await expect(page.locator('h2#add-a-passkey')).toBeVisible()
  await page.goto('./demos.html')
  for (const name of [
    'two-factor-demo.webm',
    'passkey-demo.webm',
    'passkey-required-demo.webm',
  ]) {
    const video = page.locator(`video[src$="${name}"]`)
    await expect(video).toHaveAttribute('preload', 'none')
    expect(await video.getAttribute('autoplay')).toBeNull()
    const duration = await video.evaluate(
      (element) =>
        new Promise((resolve, reject) => {
          const timeout = setTimeout(
            () => reject(new Error('Recording metadata timed out')),
            10000
          )
          element.addEventListener(
            'loadedmetadata',
            () => {
              clearTimeout(timeout)
              resolve(element.duration)
            },
            { once: true }
          )
          element.addEventListener(
            'error',
            () => {
              clearTimeout(timeout)
              reject(new Error('Security recording failed to load'))
            },
            { once: true }
          )
          element.load()
        })
    )
    expect(duration).toBeGreaterThan(1)
  }
  await expect(
    page.getByRole('heading', {
      name: 'Enable, use, and recover two-factor authentication',
    })
  ).toBeVisible()
  await expect(
    page.getByRole('heading', { name: 'Create, use, and remove a passkey' })
  ).toBeVisible()
  await expect(
    page.getByRole('heading', { name: 'Require a passkey and recover access' })
  ).toBeVisible()
})

test('archive guide, API contracts, and recordings are discoverable', async ({
  page,
}) => {
  await page.goto('./features.html')
  await page
    .locator('.vp-doc li')
    .getByRole('link', { name: 'Archives', exact: true })
    .click()
  await expect(page).toHaveURL(/guide\/archives\.html$/)
  await expect(
    page.locator('h2#choose-an-upload-profile-deliberately')
  ).toBeVisible()
  await expect(
    page.locator('h2#browse-an-archive-shared-with-you')
  ).toBeVisible()
  await expect(page.locator('h3#large-archives')).toBeVisible()
  const retainedSelection = page.locator(
    '.screenshot-button img[src$="library-archive.webp"]'
  )
  await retainedSelection.scrollIntoViewIfNeeded()
  await expect(retainedSelection).toBeVisible()
  await expect
    .poll(() => retainedSelection.evaluate((image) => image.naturalWidth))
    .toBeGreaterThan(0)
  await page.getByRole('link', { name: 'archive API', exact: true }).click()
  await expect(page).toHaveURL(/api\/archives\.html$/)
  await expect(page.locator('.vp-doc')).toContainText('profileRevision')
  await expect(page.locator('.vp-doc')).toContainText(
    'profileEffectiveRevision'
  )
  await expect(page.locator('.vp-doc')).toContainText('/archive/share/entry')
  await page.goto('./demos.html')
  for (const name of [
    'archive-browse-extract.webm',
    'archive-large-preview.webm',
    'archive-large-tgz.webm',
    'archive-create.webm',
    'archive-share-browse.webm',
  ]) {
    const video = page.locator(`video[src$="${name}"]`)
    await expect(video).toHaveAttribute('preload', 'none')
    expect(await video.getAttribute('autoplay')).toBeNull()
    const duration = await video.evaluate(
      (element) =>
        new Promise((resolve, reject) => {
          const timeout = setTimeout(
            () => reject(new Error('Archive recording timed out')),
            10000
          )
          element.addEventListener(
            'loadedmetadata',
            () => {
              clearTimeout(timeout)
              resolve(element.duration)
            },
            { once: true }
          )
          element.addEventListener(
            'error',
            () => {
              clearTimeout(timeout)
              reject(new Error('Archive recording failed to load'))
            },
            { once: true }
          )
          element.load()
        })
    )
    expect(duration).toBeGreaterThan(1)
  }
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

test('sessions and audit guides and recordings are discoverable', async ({
  page,
}) => {
  for (const [name, target] of [
    ['Login history & active sessions', /guide\/account\.html$/],
    ['Instance audit log', /admin\/audit\.html$/],
  ]) {
    await page.goto('./features.html')
    await page
      .locator('.vp-doc li')
      .getByRole('link', { name, exact: true })
      .click()
    await expect(page).toHaveURL(target)
  }
  await page.goto('./demos.html')
  for (const name of ['session-management.webm', 'audit-investigation.webm']) {
    const video = page.locator(`video[src$="${name}"]`)
    await expect(video).toHaveAttribute('preload', 'none')
    expect(await video.getAttribute('autoplay')).toBeNull()
    const duration = await video.evaluate(
      (element) =>
        new Promise((resolve, reject) => {
          const timeout = setTimeout(
            () => reject(new Error('Recording metadata timed out')),
            10000
          )
          element.addEventListener(
            'loadedmetadata',
            () => {
              clearTimeout(timeout)
              resolve(element.duration)
            },
            { once: true }
          )
          element.addEventListener(
            'error',
            () => {
              clearTimeout(timeout)
              reject(new Error('Activity recording failed to load'))
            },
            { once: true }
          )
          element.load()
        })
    )
    expect(duration).toBeGreaterThan(1)
  }
})

test('invite guides and recordings are discoverable', async ({ page }) => {
  await page.goto('./features.html')
  await page
    .locator('.vp-doc li')
    .getByRole('link', { name: 'Invite links', exact: true })
    .click()
  await expect(page).toHaveURL(/guide\/invites\.html$/)
  await expect(page.locator('h1')).toHaveText('Invite people')
  for (const name of [
    'profile-invites',
    'create-invite',
    'invite-ready',
    'register-invite',
    'register-invite-mobile',
    'invite-used',
    'revoke-invite',
    'profile-invites-mobile',
  ]) {
    const screenshot = page.locator(
      `.screenshot-button img[src$="${name}.webp"]`
    )
    await screenshot.scrollIntoViewIfNeeded()
    await expect(screenshot).toBeVisible()
    await expect
      .poll(() => screenshot.evaluate((image) => image.naturalWidth))
      .toBeGreaterThan(0)
  }
  await page.goto('./admin/users.html#invite-links')
  for (const name of [
    'settings-invites',
    'roles-invitations',
    'users-invites',
    'users-invited-by',
  ]) {
    const screenshot = page.locator(
      `.screenshot-button img[src$="${name}.webp"]`
    )
    await screenshot.scrollIntoViewIfNeeded()
    await expect
      .poll(() => screenshot.evaluate((image) => image.naturalWidth))
      .toBeGreaterThan(0)
  }
  await page.goto('./demos.html')
  for (const name of [
    'admin-invite.webm',
    'join-with-invite.webm',
    'member-invites.webm',
  ]) {
    const video = page.locator(`video[src$="${name}"]`)
    await expect(video).toHaveAttribute('preload', 'none')
    expect(await video.getAttribute('autoplay')).toBeNull()
    const duration = await video.evaluate(
      (element) =>
        new Promise((resolve, reject) => {
          const timeout = setTimeout(
            () => reject(new Error('Recording metadata timed out')),
            10000
          )
          element.addEventListener(
            'loadedmetadata',
            () => {
              clearTimeout(timeout)
              resolve(element.duration)
            },
            { once: true }
          )
          element.addEventListener(
            'error',
            () => {
              clearTimeout(timeout)
              reject(new Error('Invite recording failed to load'))
            },
            { once: true }
          )
          element.load()
        })
    )
    expect(duration).toBeGreaterThan(1)
  }
})

test('agent guide, reference, administrator page, captures, and recording are discoverable', async ({
  page,
}) => {
  await page.goto('./features.html')
  await page
    .locator('.vp-doc li')
    .getByRole('link', { name: 'AI agents (MCP)', exact: true })
    .click()
  await expect(page).toHaveURL(/guide\/agents\.html$/)
  await expect(page.locator('h1')).toHaveText('Connect an agent')
  // Each of the three pages leads to the other two.
  for (const [path, targets] of [
    ['./guide/agents.html', [/api\/mcp\.html/, /admin\/agents\.html/]],
    ['./api/mcp.html', [/guide\/agents\.html/, /admin\/agents\.html/]],
    ['./admin/agents.html', [/guide\/agents\.html/, /api\/mcp\.html/]],
  ]) {
    await page.goto(path)
    const links = await page
      .locator('.vp-doc a[href]')
      .evaluateAll((anchors) => anchors.map((anchor) => anchor.href))
    for (const target of targets)
      expect(
        links.some((link) => target.test(link)),
        `${path} links to ${target}`
      ).toBe(true)
  }
  // Every capture loads where the pages show it.
  for (const [path, names] of [
    [
      './guide/agents.html',
      [
        'connect-dialog',
        'signin-login',
        'consent',
        'connect-token',
        'connect-steps',
        'connect-claude',
        'connect-unavailable',
        'connect-custom',
        'profile-agents-card',
        'edit-permissions',
        'token-agent-access',
      ],
    ],
    ['./admin/agents.html', ['settings-mcp-server', 'audit-mcp']],
    ['./api/authentication.html', ['new-token-agent-access']],
  ]) {
    await page.goto(path)
    for (const name of names) {
      const screenshot = page.locator(
        `.screenshot-button img[src$="agents/${name}.webp"]`
      )
      await screenshot.scrollIntoViewIfNeeded()
      await expect(screenshot).toBeVisible()
      await expect
        .poll(() => screenshot.evaluate((image) => image.naturalWidth))
        .toBeGreaterThan(0)
    }
  }
  // The phone captures sit in sections that start closed.
  await page.goto('./guide/agents.html')
  for (const [summary, name] of [
    ['The same dialog on a phone', 'connect-dialog-mobile'],
    ['The same screen on a phone', 'consent-mobile'],
  ]) {
    await page.getByText(summary).click()
    const phone = page.locator(
      `.screenshot-button img[src$="agents/${name}.webp"]`
    )
    await expect(phone).toBeVisible()
    await expect
      .poll(() => phone.evaluate((image) => image.naturalWidth))
      .toBeGreaterThan(0)
  }
  await page.goto('./demos.html')
  const video = page.locator('video[src$="connect-agent.webm"]')
  await expect(video).toHaveAttribute('preload', 'none')
  expect(await video.getAttribute('autoplay')).toBeNull()
  const duration = await video.evaluate(
    (element) =>
      new Promise((resolve, reject) => {
        const timeout = setTimeout(
          () => reject(new Error('Recording metadata timed out')),
          10000
        )
        element.addEventListener(
          'loadedmetadata',
          () => {
            clearTimeout(timeout)
            resolve(element.duration)
          },
          { once: true }
        )
        element.addEventListener(
          'error',
          () => {
            clearTimeout(timeout)
            reject(new Error('Agent recording failed to load'))
          },
          { once: true }
        )
        element.load()
      })
  )
  expect(duration).toBeGreaterThan(1)
})
