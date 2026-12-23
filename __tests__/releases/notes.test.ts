import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  anchor,
  findProblems,
  readSection,
  writeNotes,
} from '../../scripts/releases/notes.mjs'

const repo = path.resolve(__dirname, '../..')
const video =
  'https://github.com/user-attachments/assets/0f8fad5b-d9cb-469f-a165-70867728950e'
const guide =
  'https://flintsh.github.io/Flare/versions/v4.1.0/hosting/maintenance.html'

const changelog = (section: string) => `# Changelog

About the page.

## 4.1.0

${section}

## 4.0.0

January 1, 2027

- Something older.
`

const film = '[Video: Hello again](https://flare.example.com/a.mp4)'
const about = `February 3, 2027 · [Updating from 4.0.0](${guide}#rollback) · ${film}

<!-- plays on GitHub: ${video} -->`
const problems = (section: string) =>
  findProblems(readSection(changelog(section), '4.1.0'), '4.1.0')

describe('release notes', () => {
  it("are ready for the version in package.json, so its release can't get stuck", () => {
    const { version } = JSON.parse(
      readFileSync(path.join(repo, 'package.json'), 'utf8')
    )
    const section = readSection(
      readFileSync(path.join(repo, 'docs/site/changelog.md'), 'utf8'),
      version
    )

    expect(findProblems(section, version)).toEqual([])
  })

  it('hold the video and its title, the changelog, a warning and one section on how to get it', () => {
    const section = readSection(
      changelog(`${about}

> [!IMPORTANT]
> Back up first.

- Uploads resume after a restart.`),
      '4.1.0'
    )

    expect(findProblems(section, '4.1.0')).toEqual([])
    expect(writeNotes(section!, '4.1.0')).toBe(`## 🎬 Hello again

${video}

We do video release notes because they're more fun :], but full notes here: [4.1.0 changelog](https://flintsh.github.io/Flare/changelog.html#_4-1-0)

> [!IMPORTANT]
> Back up first.

## 📦 Download & Deploy

\`\`\`bash
docker pull flintsh/flare:4.1.0
\`\`\`

AMD64 and ARM64, also on GitHub as \`ghcr.io/flintsh/flare:4.1.0\`. Already running Flare? Read [Updating from 4.0.0](${guide}#rollback) first.

[![Deploy on Railway](https://railway.app/button.svg)](https://railway.com/template/JVT41u?referralCode=R5s8WT)`)
  })

  it('work without a video, so a fix never waits for one', () => {
    const section = readSection(
      changelog('February 3, 2027\n\n- A fix.'),
      '4.1.0'
    )

    expect(findProblems(section, '4.1.0')).toEqual([])
    expect(writeNotes(section!, '4.1.0')).toMatch(
      /^Full notes here: \[4\.1\.0 changelog\]/
    )
  })

  it('leave a note for some people to the changelog, but no warning next to it', () => {
    const section = readSection(
      changelog(`${about}

> [!NOTE]
> For custom images.

> [!WARNING]
> Back up first.
> It takes a minute.

- A fix.`),
      '4.1.0'
    )
    const notes = writeNotes(section!, '4.1.0')

    expect(findProblems(section, '4.1.0')).toEqual([])
    expect(notes).not.toContain('For custom images')
    expect(notes).toContain(
      '\n\n> [!WARNING]\n> Back up first.\n> It takes a minute.\n\n'
    )
  })

  it.each([
    [
      'no date',
      `[Updating from 4.0.0](${guide}#rollback)\n\n- A fix.`,
      /starts with its date/,
    ],
    ['no changes', about, /lists no changes/],
    [
      'an introduction',
      `${about}\n\nThis one is big.\n\n- A fix.`,
      /flat list/,
    ],
    ['a nested list', `${about}\n\n- Search\n  - Faster.`, /flat list/],
    ['a heading', `${about}\n\n### Search\n\n- Faster.`, /flat list/],
    ['a picture', `${about}\n\n- ![Chart](https://a.b/c.webp)`, /No pictures/],
    ['bold text', `${about}\n\n- **Faster search.**`, /bold text/],
    ['excitement', `${about}\n\n- Search is so fast!`, /exclamation marks/],
    ['a paragraph', `${about}\n\n- ${'Long. '.repeat(30)}`, /at most 160/],
    [
      'a video without a copy on GitHub',
      `February 3, 2027 · ${film}\n\n- A fix.`,
      /Attach a copy/,
    ],
    [
      'a copy that GitHub only links to',
      `February 3, 2027 · ${film}\n\n<!-- plays on GitHub: https://flare.example.com/a.mp4 -->\n\n- A fix.`,
      /only its own attachments/,
    ],
    [
      'a video the changelog has no link to',
      `February 3, 2027\n\n<!-- plays on GitHub: ${video} -->\n\n- A fix.`,
      /no link to the video/,
    ],
    [
      'a video without a title',
      about.replace('Video: Hello again', 'Video in 4K') + '\n\n- A fix.',
      /holds its title/,
    ],
    [
      'a relative link',
      `${about}\n\n- See [uploads](./guide/uploading).`,
      /full address/,
    ],
    [
      'a page the handbook lacks',
      `${about}\n\n- See [this](https://flintsh.github.io/Flare/versions/v4.1.0/guide/nothing.html).`,
      /no such page/,
    ],
    [
      'a heading the handbook lacks',
      `${about}\n\n- See [this](${guide}#nothing).`,
      /no such heading/,
    ],
  ])('are refused with %s', (_, section, reason) => {
    expect(problems(section)).toEqual([expect.stringMatching(reason)])
  })

  it('stop the workflow when the version has no section', () => {
    const run = () =>
      execFileSync(
        process.execPath,
        [path.join(repo, 'scripts/releases/notes.mjs'), '0.0.1'],
        { stdio: 'pipe' }
      )

    expect(run).toThrow(/has no "## 0\.0\.1" section/)
  })

  it('link to the ids VitePress gives its headings', () => {
    expect(anchor('3.2.2')).toBe('_3-2-2')
    expect(anchor('Upgrading from 3.2.1 to 3.2.2')).toBe(
      'upgrading-from-3-2-1-to-3-2-2'
    )
    expect(anchor('Backups, upgrades, and maintenance')).toBe(
      'backups-upgrades-and-maintenance'
    )
  })
})
