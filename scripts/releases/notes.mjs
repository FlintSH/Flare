// Prints the notes GitHub shows for a release: its video under the video's
// title, the link to the changelog, and one section on how to get it.
// Everything else would only make the page harder to read, so it stays in the
// changelog.
//
//   node scripts/releases/notes.mjs 3.2.2
//
// Everything comes from the version's section in docs/site/changelog.md. The
// Release workflow publishes what this prints. When the section isn't ready,
// this says why and fails, and the workflow stops before it builds an image.
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const site = resolve(import.meta.dirname, '../../docs/site')
const docs = 'https://flintsh.github.io/Flare'
const longestChange = 160
// GitHub plays a video inside the notes only from its own attachments. A video
// from anywhere else, Flare included, comes out as a link. So the changelog
// links the film where it's hosted, and names GitHub's copy in a comment.
const attachment =
  /^https:\/\/github\.com\/user-attachments\/assets\/[\da-f-]+$/
const player = /^<!-- plays on GitHub: (\S+) -->$/

/** The id VitePress gives a heading. */
export const anchor = (heading) =>
  heading
    .replace(/[\s~`!@#$%^&*()\-_+=[\]{}|\\;:"'“”‘’<>,.?/]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/^(\d)/, '_$1')
    .toLowerCase()

/** The version's part of the changelog, or null when it has none. */
export function readSection(changelog, version) {
  const start = `\n## ${version}\n`
  if (!changelog.includes(start)) return null
  const [about = '', ...lines] = changelog
    .split(start)[1]
    .split('\n## ')[0]
    .split('\n')
    .filter((line) => line.trim())
  const links = [...about.matchAll(/\[([^\]]+)\]\(([^)]+)\)/g)].map(
    ([link, text, url]) => ({ link, text, url })
  )
  const film = links.find(({ text }) => text.startsWith('Video'))
  return {
    date: about.split(' · ')[0],
    guide: links.find(({ text }) => text.startsWith('Updating')),
    film,
    title: film?.text.match(/^Video: (\S.*)$/)?.[1],
    video: lines.map((line) => line.match(player)?.[1]).find(Boolean),
    // Each "> [!WARNING]" box with the lines below it.
    boxes: lines
      .filter((line) => line.startsWith('>'))
      .join('\n')
      .split(/\n(?=> \[!)/),
    changes: lines.filter((line) => !/^>|^<!-- plays/.test(line)),
    text: [about, ...lines].join('\n'),
  }
}

/** What keeps a section from being published, as sentences. */
export function findProblems(section, version) {
  if (!section)
    return [`docs/site/changelog.md has no "## ${version}" section.`]
  const problems = []
  if (!/^[A-Z][a-z]+ \d{1,2}, \d{4}$/.test(section.date))
    problems.push(
      `The section starts with its date, like "December 23, 2026", not "${section.date}".`
    )
  if (!section.changes.length) problems.push('The section lists no changes.')
  for (const line of section.changes) {
    const change = line.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    if (!/^- \S/.test(line))
      problems.push(`Only one flat list goes in a section: "${line}"`)
    else if (/!|\*\*/.test(change))
      problems.push(`No pictures, bold text or exclamation marks: "${line}"`)
    else if (change.length - 2 > longestChange)
      problems.push(
        `${change.length - 2} characters, at most ${longestChange}: "${line}"`
      )
  }
  const { film } = section
  if (film && !section.title)
    problems.push(
      `The link to the video holds its title, like "Video: What's in the box?", not "${film.text}".`
    )
  if (section.video && !attachment.test(section.video))
    problems.push(
      `GitHub plays only its own attachments, so the notes can't play ${section.video}`
    )
  if (film && !section.video)
    problems.push(
      `The notes can't play ${film.url}. Attach a copy to the pull request and add its address as "<!-- plays on GitHub: https://… -->".`
    )
  if (section.video && !film)
    problems.push('The date line has no link to the video.')
  for (const [, url] of section.text.matchAll(/\]\(([^)]+)\)/g)) {
    // The changelog goes live before the release's own handbook does, so a
    // relative link could point at a page that isn't there yet.
    if (!url.startsWith('https://'))
      problems.push(`Links need the full address: ${url}`)
    const own = `${docs}/versions/v${version}/`
    if (!url.startsWith(own)) continue
    const [page, hash] = url.slice(own.length).split('#')
    const file = resolve(site, page.replace(/\.html$/, '.md'))
    const headings = existsSync(file)
      ? [...readFileSync(file, 'utf8').matchAll(/^#+ (.+)$/gm)]
      : null
    if (!headings) problems.push(`The handbook has no such page: ${url}`)
    else if (hash && !headings.some(([, text]) => anchor(text) === hash))
      problems.push(`That page has no such heading: ${url}`)
  }
  return problems
}

export function writeNotes(section, version) {
  const changelog = `[${version} changelog](${docs}/changelog.html#${anchor(version)})`
  const { guide } = section
  return [
    section.video && `## 🎬 ${section.title}`,
    section.video,
    section.video
      ? `We do video release notes because they're more fun :], but full notes here: ${changelog}`
      : `Full notes here: ${changelog}`,
    // A note can wait for the changelog. A warning is for everybody who updates.
    ...section.boxes.filter((box) => !box.startsWith('> [!NOTE]')),
    '## 📦 Download & Deploy',
    // Longer commands are cut off on a phone.
    `\`\`\`bash\ndocker pull flintsh/flare:${version}\n\`\`\``,
    [
      `AMD64 and ARM64, also on GitHub as \`ghcr.io/flintsh/flare:${version}\`.`,
      guide && `Already running Flare? Read ${guide.link} first.`,
    ]
      .filter(Boolean)
      .join(' '),
    '[![Deploy on Railway](https://railway.app/button.svg)](https://railway.com/template/JVT41u?referralCode=R5s8WT)',
  ]
    .filter(Boolean)
    .join('\n\n')
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [version] = process.argv.slice(2)
  if (!/^\d+\.\d+\.\d+$/.test(version || ''))
    throw new Error('Usage: node scripts/releases/notes.mjs VERSION')
  const section = readSection(
    readFileSync(resolve(site, 'changelog.md'), 'utf8'),
    version
  )
  const problems = findProblems(section, version)
  if (problems.length) {
    console.error(
      [`The changelog isn't ready for ${version}:`, ...problems].join('\n- ')
    )
    process.exit(1)
  }
  console.log(writeNotes(section, version))
}
