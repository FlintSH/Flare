// Prints the notes GitHub shows for a release: its video, what to do before
// updating, the changelog and the deployment links.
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
// GitHub plays a video inside the notes only from its own attachments.
const attachment =
  /^https:\/\/github\.com\/user-attachments\/assets\/[\da-f-]+$/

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
  const links = [...about.matchAll(/\[([^\]]+)\]\(([^)]+)\)/g)]
  return {
    date: about.split(' · ')[0],
    links: Object.fromEntries(links.map(([, text, url]) => [text, url])),
    before: lines.filter((line) => line.startsWith('>')),
    changes: lines.filter((line) => !line.startsWith('>')),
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
  const { Video: video } = section.links
  if (video && !attachment.test(video))
    problems.push(
      `[Video] has to be the address GitHub gives an attached video, or the notes can't play it: ${video}`
    )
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
  const { Video: video, '4K': best } = section.links
  const updating = Object.entries(section.links).find(([text]) =>
    text.startsWith('Updating')
  )
  return [
    video,
    section.before.join('\n'),
    [
      `**[Full changelog](${docs}/changelog.html#${anchor(version)})**`,
      updating && `[${updating[0]}](${updating[1]})`,
      best && `[Video in 4K](${best})`,
    ]
      .filter(Boolean)
      .join(' · '),
    [
      '```bash',
      `docker pull docker.io/flintsh/flare:${version}`,
      `docker pull ghcr.io/flintsh/flare:${version}`,
      '```',
    ].join('\n'),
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
