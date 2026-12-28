---
title: Contribute to the docs
description: How to fix a page of the handbook, check it, and publish a release or the site.
---

# Contribute to the docs

The handbook is in the Flare repository under `docs/site/`, and the rules for changing it are in [AGENTS.md](https://github.com/FlintSH/Flare/blob/main/AGENTS.md).

## Fix a page

To fix `/guide/uploading.html`, edit `docs/site/guide/uploading.md` and open a pull request.

If you changed Flare itself, these files in `docs/site/` describe it:

| You changed                      | Edit                                                              |
| -------------------------------- | ----------------------------------------------------------------- |
| A permission                     | `admin/roles.md`                                                  |
| A route for API tokens           | `public/openapi.json` (the table on the API page is made from it) |
| A token scope                    | `api/index.md`                                                    |
| An environment variable          | `hosting/configuration.md`                                        |
| The MCP server                   | `api/mcp.md` and `guide/agents.md`                                |
| What people have to do to update | `hosting/maintenance.md`, under **From your version**             |

When you remove a page, add its old address to `docs/site/scripts/redirects.mjs` with the page or heading that replaces it. The build fails if that doesn't exist.

A merged fix is in the [rolling docs](https://flintsh.github.io/Flare/rolling/) first and in the default handbook after the next release. The homepage, the top navigation, the changelog and the [versions page](./versions) come straight from `main` instead. Link only to released pages there, and on the versions page to ones that every release has.

## Preview and check

You need Node.js 24 or newer. From the repository root, this starts a preview and prints its address:

```sh
npm ci --prefix docs/site
npm run dev --prefix docs/site
```

CI runs these checks on your pull request, so run them first:

```sh
cd docs/site
npx prettier --write .
npm run check:coverage
npm run build
npx playwright install chromium
npm test
```

Build again after every edit, because `npm test` looks at the last build. `check:coverage` notices a token route, permission, scope or `FLARE_` option that isn't mentioned, but not a wrong sentence about it.

Links and pictures in a Vue component need `withBase()`, because the public site is under `/Flare/`. To test that, put `DOCS_BASE=/Flare/` in front of `npm run build` and `npm test`.

## Screenshots and recordings

Take screenshots in the real app, with demonstration data and no real secret, file, account or working token in them. The [verify skill](https://github.com/FlintSH/Flare/blob/main/.agents/skills/verify/SKILL.md) starts it with a database you can throw away.

Put them in `docs/images/` without a subfolder. This shows `docs/images/library.webp`, and the path has to be written out, because the build searches for it:

```vue
<Screenshot
  src="/screenshots/library.webp"
  alt="The Files page with its search field, the folder row and six file cards."
/>
```

Restart `dev` after adding one, because `prepare-assets.mjs` only makes its WebP copy at the start.

The site's only recordings are the homepage's, in `.github/assets/landing/`. The README has its own in `.github/assets/readme/`, so record both when the steps change. The tool logos in `landing/tools/` aren't under Flare's license. If you add or change one, update `CREDITS.txt` and the license texts beside it.

## Project credits and the author button

Every page ends with the credit to FlintSH and its link to `https://fl1nt.dev`, the MIT license and xNefas's icon credit. All of it is required and comes from `docs/site/.vitepress/theme/components/ProjectCredit.vue`.

The 88×31 button is loaded from `https://fl1nt.dev/images/mybutton.gif`. Don't copy, stretch, recolor or redraw it.

The version and commit on every page and in `build-info.json` come from the build. Never type them in.

## Publish an application release

The **Release** workflow starts when the commit that raises `version` in the root `package.json` lands on `main`, and nobody gets asked again. The rules for the changelog and the video are in [AGENTS.md](https://github.com/FlintSH/Flare/blob/main/AGENTS.md#releases).

1. In the same commit, add a section at the top of `docs/site/changelog.md`:

   ```md
   ## 3.3.0

   December 27, 2026 · [Updating from 3.2.2](https://flintsh.github.io/Flare/versions/v3.3.0/hosting/maintenance.html#upgrading-from-3-2-2-to-3-3-0) · [Video: Any second now](https://files.example.com/….mp4)

   <!-- plays on GitHub: https://github.com/user-attachments/assets/… -->

   > [!WARNING]
   > What people have to do before they update, or the security hole this fixes.

   - Finishing a 500 MB upload on local storage: 0.1 seconds (was 3.7).
   ```

   Links need their full address, with the version in it for handbook pages, because the changelog is online before the release's handbook. The notes on GitHub repeat a `[!WARNING]` or `[!IMPORTANT]` box, but not a `[!NOTE]`.

2. If updating takes more than pulling the image, write the steps under [From your version](./hosting/maintenance#from-your-version) and link them as **Updating from**. Then shorten the steps of the release before to one row of the table there, with a link to its own handbook.

3. Link the video in the date line and attach a copy to the pull request, because the notes only play GitHub's own attachments. Drop it into a comment or run `gh pr comment NUMBER --attach film.mp4` (GitHub CLI 2.99 or newer). An H.264 MP4 of up to 10 MB works. Put its address behind `plays on GitHub`.

4. Print the notes. If the changelog isn't ready, this says why:

   ```sh
   node scripts/releases/notes.mjs 3.3.0
   ```

5. Run the [documentation checks](#preview-and-check), because the release doesn't wait for the build and `npm test`, and one broken link stops every later build of the site. Run `bun audit` and `npm audit --prefix docs/site` too, because no workflow does.

Never create the `vX.Y.Z` tag yourself. If it exists, nothing is released and the run is green anyway.

If a check fails by chance, re-run the failed jobs. If it needs a fix, push that to `main` and run `gh workflow run release.yml`.

## Publish the site

The **Documentation** workflow publishes the site after each release and rolling build, and when the handbook changes on `main`. Set **Settings → Pages** to **GitHub Actions** and the Actions variable `DOCS_PAGES_ENABLED` to `true`, otherwise the site is built but never published. `DOCS_BASE` is `/<repository>/` unless you set that variable too.

If a run fails, the old site is still up. Fix the cause and run the workflow on `main` again.

From the repository root, this builds and tests the site with all its releases. It uses your `gh` login:

```sh
git fetch origin main 'refs/tags/v*:refs/tags/v*'
npm ci --prefix docs/site
DOCS_BASE=/Flare/ npm run build:releases --prefix docs/site
DOCS_BASE=/Flare/ npm run test:releases --prefix docs/site
```

Set `DOCS_BUILD_CONCURRENCY=1` if you run out of memory.
