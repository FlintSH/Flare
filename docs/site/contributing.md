---
title: Contribute to the docs
description: How to fix a page of the handbook, check it, and publish a release or the site.
---

# Contribute to the docs

The handbook lives in the Flare repository, under `docs/site/`. The rules for changing it are in [AGENTS.md](https://github.com/FlintSH/Flare/blob/main/AGENTS.md).

## Fix a page

To fix `/guide/uploading.html`, edit `docs/site/guide/uploading.md` and open a pull request ([how that works](https://github.com/FlintSH/Flare/blob/main/CONTRIBUTING.md)). Once it's merged, your fix is in the [rolling docs](https://flintsh.github.io/Flare/rolling/) first, and in the default handbook after the next release.

The homepage, the top navigation, the changelog and the [versions page](./versions) don't wait for the release, so don't link to a new page there yet. The versions page is in every older handbook too, and its links have to work in all of them.

If you changed Flare itself, update the file in `docs/site/` that describes it:

| You changed                      | Edit                                                              |
| -------------------------------- | ----------------------------------------------------------------- |
| A permission                     | `admin/roles.md`                                                  |
| A route for API tokens           | `public/openapi.json` (the table on the API page is made from it) |
| A token scope                    | `api/index.md`                                                    |
| An environment variable          | `hosting/configuration.md`                                        |
| The MCP server                   | `api/mcp.md` and `guide/agents.md`                                |
| What people have to do to update | `hosting/maintenance.md`, under **What your version needs**       |

When you remove a page, add its old address to `docs/site/scripts/redirects.mjs`, with the page or heading that replaces it.

## Preview and check

You need Node.js 24 or newer. Run this from the repository root and open the address it prints:

```sh
npm ci --prefix docs/site
npm run dev --prefix docs/site
```

Run these checks before you open the pull request. CI runs them too:

```sh
cd docs/site
npx prettier --write .
npm run check:coverage
npm run build
npx playwright install chromium
npm test
```

`npm test` tests the last build, so build again if you've changed anything since. `check:coverage` looks for token routes, permissions, scopes and `FLARE_` options that the handbook never mentions.

In a Vue component, links and pictures need `withBase()`, because the public site is under `/Flare/`. To test that, put `DOCS_BASE=/Flare/` in front of `npm run build` and `npm test`.

## Screenshots and recordings

Take screenshots in the real app, with made-up files and accounts. The commands to start Flare with a throwaway database are in [SKILL.md](https://github.com/FlintSH/Flare/blob/main/.agents/skills/verify/SKILL.md). Check that there's no real secret or working token in the picture.

Put the picture straight into `docs/images/`. On the page, that folder is called `/screenshots/`:

```vue
<Screenshot
  src="/screenshots/library.webp"
  alt="The Files page with its search field, the folder row and six file cards."
/>
```

If a new picture doesn't show up, restart `npm run dev`.

Only the homepage and the README have recordings, in `.github/assets/landing/` and `.github/assets/readme/`. If the steps they show change, record both again.

When you add or change a tool logo in `.github/assets/landing/tools/`, update `CREDITS.txt` and the license texts next to it. The logos aren't under Flare's license.

## Project credits and the author button

The credits under every page are in `docs/site/.vitepress/theme/components/ProjectCredit.vue`. Leave all of them in: FlintSH with the link to `https://fl1nt.dev`, the 88×31 button, the MIT license and xNefas for the icon.

The button is loaded from `https://fl1nt.dev/images/mybutton.gif`. Don't copy, stretch, recolor or redraw it.

## Publish an application release

To release a new version of Flare, raise `version` in the root `package.json`. The **Release** workflow starts as soon as that commit lands on `main`. Nobody gets asked again, so finish this list before you merge. The rules for the changelog and the video are in [AGENTS.md](https://github.com/FlintSH/Flare/blob/main/AGENTS.md#releases).

1. In the same commit, add a section at the top of `docs/site/changelog.md`:

   ```md
   ## 3.3.0

   December 27, 2026 · [Updating from 3.2.2](https://flintsh.github.io/Flare/versions/v3.3.0/hosting/maintenance.html#upgrading-from-3-2-2-to-3-3-0) · [Video: Any second now](https://files.example.com/….mp4)

   <!-- plays on GitHub: https://github.com/user-attachments/assets/… -->

   > [!WARNING]
   > What people have to do before they update, or the security hole this fixes.

   - Finishing a 500 MB upload on local storage: 0.1 seconds (was 3.7).
   ```

   Links need their full address, with the version in it if they go to a handbook page. The notes on GitHub repeat every box except a `[!NOTE]`.

2. Update [Rollback](./hosting/maintenance#rollback), which names the versions you can go back to. If people have to do more than pull the image, also write the steps under [What your version needs](./hosting/maintenance#from-your-version) and link them as **Updating from**. Then shorten the previous release's steps to one row of the table there, with a link to its handbook.

3. Link the video in the date line. The notes on GitHub need a copy that was uploaded there: drop it into a comment on the pull request or run `gh pr comment NUMBER --attach film.mp4` (GitHub CLI 2.99 or newer). An H.264 MP4 of up to 10 MB works. Put the address of that copy behind `plays on GitHub`.

4. Print the notes, or the reasons why the changelog isn't ready:

   ```sh
   node scripts/releases/notes.mjs 3.3.0
   ```

5. Run the [documentation checks](#preview-and-check). The release doesn't wait for the site's build or `npm test`, and a broken link in a released handbook stops every later build of the site. Also run `bun audit` and `npm audit --prefix docs/site`.

Never create the `vX.Y.Z` tag yourself. The workflow would think the version is out, release nothing and be green anyway.

If a check fails by chance, re-run the failed jobs. If it needs a fix, push that to `main` and run `gh workflow run release.yml`.

## Publish the site

The **Documentation** workflow publishes the site after each release and rolling build, and when the handbook changes on `main`. If a run fails, the old site stays up.

To switch publishing on, choose **GitHub Actions** under **Settings → Pages** and set the Actions variable `DOCS_PAGES_ENABLED` to `true`. If the site isn't under `/<repository>/`, also set `DOCS_BASE` to its path.

Run this from the repository root to build and test the site with all its releases. It uses your `gh` login:

```sh
git fetch origin main 'refs/tags/v*:refs/tags/v*'
npm ci --prefix docs/site
DOCS_BASE=/Flare/ npm run build:releases --prefix docs/site
DOCS_BASE=/Flare/ npm run test:releases --prefix docs/site
```

If you run out of memory, set `DOCS_BUILD_CONCURRENCY=1`.
