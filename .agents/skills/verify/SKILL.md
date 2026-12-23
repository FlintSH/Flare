---
name: verify
description: Start the real Flare app from this checkout with a disposable database, sign in, exercise it in a headless browser and prove whether a change works. Use before calling any Flare change done, when asked to test, verify, run, try or screenshot Flare, to reproduce a bug, and when you need a running local instance or a signed-in test account. Not for the handbook alone.
---

# Verify Flare

Unit tests passing is not proof. Flare's reported bugs mostly got past green
tests: a share page that stayed 404, an avatar drawn twice, a setup that sent
people back to setup. Run the app and look.

The commands are in [`.tinderbox/project.json`](../../../.tinderbox/project.json).
`tb verify GROUP` runs a group; without `tb`, run its lines from the repository
root. `flare` below stands for `node .agents/skills/verify/flare.mjs`.

## 1. Start

```sh
flare up       # install, build, empty database, start: about a minute the first time
flare core     # setup, both accounts and the core flows: about 20 s
```

`up` prints the address, database URL and folder. After a code change, run `up`
again: it rebuilds and restarts with the same data. `down` then `up` gives an
empty instance. `up KEY=VALUE` passes settings to Flare. `core` downloads its
browser when it is missing.

It takes free ports and a folder in the temp directory that belongs to this
checkout, so other worktrees can run theirs. Uploads stay out of the checkout.

**Accounts.** `core` leaves two signed-in browser states in the printed folder:
`desktop.json` (administrator, `admin@verify.test`) and `phone.json` (member,
`member@verify.test`), password `Verify-demo-only-2026!`.

## 2. Exercise

`core` drives Chromium at 1440 px as the administrator and at 390 px as a
member, with a signed-out visitor opening what they share: setup, refused and
good sign-in, a picture, a video and an 11 MB upload in parts compared byte for
byte, thumbnails, search, share page, private and public again, paste, short
link, a saved setting, delete, sign out. It fails on browser errors, answers of
500 and up, and pages that scroll sideways.

**Then check what you changed.** `core` doesn't know about your change. Go
through its entry points at both sizes in the running app, with
`playwright-cli` or a short script:

```js
// tmp/check.mjs (Git ignores tmp/), run from the repository root
import playwright from '../docs/site/node_modules/playwright/index.js'

const [origin, folder] = process.argv.slice(2) // as `flare status` prints them
const browser = await playwright.chromium.launch()
const context = await browser.newContext({
  storageState: `${folder}/phone.json`,
  viewport: { width: 390, height: 844 },
})
const page = await context.newPage()
page.on('pageerror', (error) => console.log('page error:', error.message))
await page.goto(`${origin}/dashboard/urls`)
await page.screenshot({ path: 'tmp/links-phone.png' })
await browser.close()
```

`core.mjs` beside this file has working selectors for the main screens.

Pick the rest from the diff:

| Changed                                                                                | Also run                                                                                                              |
| -------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Anything                                                                               | groups `types`, `lint`, `format`, `e2e`, then `tests`                                                                 |
| Uploads, limits, storage                                                               | group `upload`; cut an upload off and resume it; a file at and just over the limit                                    |
| Share pages, file delivery, access                                                     | visitor, other member and administrator; status, `Cache-Control` and `Content-Length`; `flare core --browser firefox` |
| Thumbnails, video, OCR, visual search, archives, exports, mail, webhooks, dependencies | `flare media` (24 checks on an instance of its own)                                                                   |
| Setup, sign-in, sessions, roles                                                        | a new instance; end the session in a second browser; a member without the permission; `scripts/roles/verify.cjs`      |
| Settings, saves, deletion                                                              | reload after saving; two tabs; a slow answer; nested folders                                                          |
| Pastes, links, folders, tags                                                           | the rules in the handbook at their edges: a name that is taken, in other letter case, from a second account           |
| Layout, theme                                                                          | both sizes and both themes, screenshots before and after                                                              |
| `server/`, `lib/http/`, start and stop                                                 | group `tests` covers the server under Bun; `curl -v` real answers                                                     |
| Migrations                                                                             | upgrade a database made by `main`, with data in it                                                                    |
| Dockerfile, `docker/`                                                                  | CI only, unless this machine has Docker: say so                                                                       |
| Handbook, API, webhooks                                                                | group `docs`, and the [checks in AGENTS.md](../../../AGENTS.md#checks)                                                |

One file at a time: `flare test __tests__/tags/rule-offer.test.ts`. It gives the
suites every database CI does, and runs the Bun-only ones under Bun.

`e2e` empties and removes the instance, so do your own checks before it or
after a new `up`.

For a bug, reproduce it first and keep the same steps for the fix. To compare
with the code before your change, run it beside yours, on its own data:

```sh
git worktree add --detach ../flare-before origin/main
node ../flare-before/.agents/skills/verify/flare.mjs up
# when done: the same with `down`, then
git worktree remove --force ../flare-before
```

## 3. Decide

It passes when every group above exits with 0, `core` said `0 failed, 0 not run`
within `e2e`, and you saw the changed behavior work in the running app. Open the screenshots in
`tmp/verify/`: a check can pass on a page that looks wrong.

Report, briefly:

- what you did in the app and what happened, before and after for a fix
- passed, failed, skipped and not run, as separate numbers. Skipped isn't passed.
  `tests` skips 28: 25 run right after under Bun, 3 need the real OCR model
- screenshots at both sizes when something visible changed
- what you didn't check

A failure that isn't yours: run the same on `origin/main` before saying so.
Report product bugs you come across. Fix them only when asked.

## 4. Stop

```sh
flare down
```

It ends this checkout's instance and removes its data. A forgotten one ends
after four hours. PostgreSQL and Bun stay in `~/.cache/flare-verify` for the
next run.

## Traps

| What happens                               | Why, and what to do                                                                                                                                                                                                                     |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Hundreds of tests skipped, run still green | Plain `vitest` has no databases. Use `flare test`                                                                                                                                                                                       |
| Tests time out, different ones each time   | The machine is busy. `flare test` reruns the failed files alone and says so                                                                                                                                                             |
| Works here, fails in CI, or the reverse    | Bun differs. `flare` uses the version in the `Dockerfile`; a bare `bun` may not be it                                                                                                                                                   |
| `bun x tsc` downloads something odd        | Nothing is installed yet. `up` first                                                                                                                                                                                                    |
| Light theme shots come out dark            | The instance's theme wins over the browser's. As administrator send `PATCH /api/settings` `{"settings":{"appearance":{"theme":"light"}}}` with an `Origin` header, and `PATCH /api/customization/preferences` `{"themeMode":"inherit"}` |
| A screenshot shows half a transition       | Wait for the page to settle, then look again before reporting contrast                                                                                                                                                                  |
| A write answers 403                        | It needs `Origin` equal to the printed address: `localhost`, not `127.0.0.1`                                                                                                                                                            |
| 429 after many runs                        | Limits are per address and minute, and per account for sign-ins. Reuse the saved states, or `up` to restart                                                                                                                             |
| Chromium misses a library                  | `npx playwright install-deps chromium` in `docs/site` needs root. Otherwise unpack the packages and set `LD_LIBRARY_PATH`, which `flare` passes on                                                                                      |
| An old `scripts/*/verify-ui.cjs` fails     | CI doesn't run them and several lag behind the interface. Try it on `main` first                                                                                                                                                        |
| The handbook's tests find port 4175 taken  | Somebody else's run. Wait; don't stop it                                                                                                                                                                                                |

**Never end a process you looked up** by name, port or number, and never use
`pkill`. A test that killed its "parent's parent" took down everything on this
project's machine twice, because orphans belong to the user's service manager.
`flare down` only ends what it started. One build and two browsers at a time.
