# Working on Flare

When a change alters what a user, administrator, operator or integration sees,
update the handbook pages that describe it in the same commit. That includes
fixes, removals, defaults, limits and permissions. Any other change needs no
handbook edit.

## Documentation location and boundaries

- The public handbook lives in `docs/site/`, an independently built VitePress site.
- Keep it in this repository so implementation and documentation ship together.
- Preserve automatic version/commit provenance on every page and in
  `build-info.json`. Never hardcode a release label or conceal uncommitted changes.
- Preserve the handbook’s creator credit linking to `https://fl1nt.dev`, its
  official 88×31 button, and xNefas’s icon attribution. Follow the
  [credit and asset guidance](docs/site/contributing.md#project-credits-and-the-author-button).
- The existing `docs/*.md` files are historical engineering notes and linked
  references. Keep any affected live references accurate; put new public guidance
  in the handbook, and cross-link rather than create a second canonical guide.
- Keep docs tooling out of Flare’s runtime dependencies and Docker image. Run
  `npm ci --prefix docs/site`; the docs have their own lockfile.
- Do not commit generated site output, dependency directories, copied screenshots,
  copied recordings, or caches. `prepare-assets.mjs` generates optimized assets
  from the existing source assets.
- `docs/images` and `.github/assets` hold only files that the handbook, README,
  homepage or a script uses. Attach pull request captures to the pull request
  (`gh pr create --attach`); do not commit them.

## Releases

A release is one video, the changelog and the ways to deploy it. The notes on
GitHub are the video under its title, a link to the changelog and one Download &
Deploy section. `scripts/releases/notes.mjs` makes them from the version's section
in `docs/site/changelog.md`. Before changing what it writes, look at the result
in a real release page on desktop and phone.

- The changelog is one flat list of plain facts: what is different now, with the
  old value in brackets when both were measured. No introduction, headings,
  pictures, praise or first person, and nothing that only changes the code.
- What everyone has to do before updating, and security fixes, go in a warning
  above the list. The notes repeat it, so it's never only in the video. A note
  for some people stays in the changelog.
- Every release gets a video of what this version changed against the last one,
  with a title and measured numbers. Only an urgent fix goes out without one.
- The commit that raises the version in `package.json` publishes the release as
  soon as it lands on `main`. Follow
  [Publish an application release](docs/site/contributing.md#publish-an-application-release).

## Checks

### Local visual testing

Follow the [verify skill](.agents/skills/verify/SKILL.md) to start Flare with
disposable data, sign in and exercise it in a headless browser. `tb verify` runs
the named checks in `.tinderbox/project.json`.
Inspect screenshots and report the routes exercised and any coverage gaps.
See the [contribution guide](docs/site/contributing.md) for the test databases.

### Documentation checks

```sh
npm ci --prefix docs/site
npm run check:coverage --prefix docs/site
npm run build --prefix docs/site
# First browser-test run on a machine:
cd docs/site
npx playwright install chromium
npm test
```

`check:coverage` compares every implemented API route to the endpoint inventory,
named-token routes to OpenAPI operations/scopes, supported environment variables
to the configuration reference, and the canonical webhook schema to its download.
`build` rejects broken internal links, anchors, missing assets, and invalid OpenAPI
references. Use repository tests appropriate to the implementation change in
addition to these docs checks.

## Writing and examples

- Write for the person doing the task. Use real UI labels and exact routes/options.
- Verify against source, not memory or marketing copy. Document actual defaults,
  inheritance, units, roles, visibility rules, and limitations explicitly.
- Keep secrets out of URLs, screenshots, committed examples, and browser storage.
  Use environment variables/placeholders. Do not add real network calls to the
  docs playground without an explicitly designed and reviewed security model.
- Never imply named tokens authorize session-only or admin endpoints.
- Take screenshots and recordings from the real app with demonstration data, and
  check them for stale controls and private data. Label simulations as simulations.
  Supply alt text and written video transcripts.
- Prefer a runnable minimal example followed by options and troubleshooting.
- Keep cross-links relative or base-aware. Use `withBase` for Vue-rendered links
  and assets. The site must work at `/` and under a repository subpath.
- Follow [the docs contribution guide](docs/site/contributing.md) for publishing,
  asset handling, testing, and the definition of complete coverage.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
