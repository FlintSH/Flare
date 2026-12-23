import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const runs = (program: string, ...args: string[]) =>
  spawnSync(program, args, { stdio: 'ignore' }).status === 0

/** Whether this computer has what the commands of transfer URLs need. */
export const HAS_SHELL = runs('sh', '-c', ':') && runs('curl', '--version')

/** Names a script gets wrong when it splits, expands or echoes them. */
export const ODD_NAMES = [
  'two  spaces.txt',
  ' space first',
  'space last ',
  `it's "quoted".txt`,
  'cost $HOME $(id) `id`.txt',
  'a;b&c|d>e<f.txt',
  '-rf',
  '*',
  '100% %s.txt',
  '#hash ?query=1&b.txt',
  '日本語 ünï.txt',
]

/** A path as it is written in a shell. */
const quoted = (path: string) => `'${path.replaceAll("'", `'\\''`)}'`

/**
 * Runs a command as an agent does: copied from an answer, with these paths
 * in place of the one it ends in. Nothing of this computer's own settings
 * for `curl` reaches it; its home is `folder`.
 */
export async function runCommand(
  command: string,
  paths: string[],
  folder: string,
  env: Record<string, string> = {}
) {
  const notes = await mkdtemp(join(tmpdir(), 'run-command-'))
  const copied = join(notes, 'command.sh')
  await writeFile(
    copied,
    command.replace(/\/path\/to\/\w+$/, () => paths.map(quoted).join(' '))
  )
  const child = spawn('sh', [copied], {
    cwd: folder,
    env: { NODE_ENV: 'test', PATH: process.env.PATH, HOME: folder, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let out = ''
  let errors = ''
  child.stdout.setEncoding('utf8').on('data', (text) => (out += text))
  child.stderr.setEncoding('utf8').on('data', (text) => (errors += text))
  const code = await new Promise<number | null>((resolve, reject) => {
    child.once('error', reject)
    child.once('close', resolve)
  }).finally(() => rm(notes, { recursive: true, force: true }))
  const lines = out.split('\n').filter(Boolean)
  return {
    code,
    errors,
    /** What it said of each file, in no order: several go side by side. */
    files: lines.slice(0, -1).sort(),
    /** Its last line, which counts them. */
    summary: lines.at(-1),
  }
}

/** Writes files into a folder, by the paths they have in it. */
export async function writeTree(
  folder: string,
  files: Record<string, string | Uint8Array>
) {
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(folder, path)), { recursive: true })
    await writeFile(join(folder, path), content)
  }
}

/**
 * What a file holds, to compare two: the bytes of a short one, and of a longer
 * one its size and checksum, because printing how two of those differ takes
 * minutes.
 */
export function told(content: string | Uint8Array) {
  const bytes = Buffer.from(content as string)
  return bytes.length < 500
    ? bytes.toString('latin1')
    : `${bytes.length} bytes, ${createHash('sha256').update(bytes).digest('hex')}`
}

/** What each file of a tree holds, by its path. */
export const toldOf = (files: Record<string, string | Uint8Array>) =>
  Object.fromEntries(
    Object.entries(files).map(([path, content]) => [path, told(content)])
  )

/** What each file in a folder and the ones below it holds, by its path. */
export async function readTree(folder: string) {
  const files: Record<string, string> = {}
  for (const entry of await readdir(folder, {
    recursive: true,
    withFileTypes: true,
  }))
    if (entry.isFile()) {
      const path = join(entry.parentPath, entry.name)
      files[path.slice(folder.length + 1)] = told(await readFile(path))
    }
  return files
}
