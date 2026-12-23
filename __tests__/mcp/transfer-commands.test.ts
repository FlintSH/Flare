import { randomBytes } from 'node:crypto'
import {
  mkdtemp,
  readdir,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from 'node:fs/promises'
import {
  type IncomingMessage,
  type Server,
  type ServerResponse,
  createServer,
} from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buffer } from 'node:stream/consumers'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { downloadCommand, listLine } from '@/lib/mcp/download-command'
import { uploadCommand } from '@/lib/mcp/upload-command'

import {
  HAS_SHELL,
  ODD_NAMES,
  readTree,
  runCommand,
  writeTree,
} from './run-command'

/**
 * The commands `create_upload_url` and `create_download_url` hand out, run by
 * a real shell against a stand-in that speaks for Flare and for the proxies
 * in front of it. Against Flare itself they run in transfers-database.test.ts.
 */
const suite = HAS_SHELL ? describe : describe.skip

// Each command starts several processes for every file it moves.
vi.setConfig({ testTimeout: 30_000 })

const MiB = 1024 * 1024

type Answer = (
  request: IncomingMessage & { path: string },
  response: ServerResponse
) => unknown

const servers: Server[] = []
let root: string

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'transfer-commands-'))
})
afterAll(async () => {
  for (const server of servers) {
    server.closeAllConnections()
    server.close()
  }
  await rm(root, { recursive: true, force: true })
})

/** A folder of its own for one test, and a server that answers it. */
async function stage(answer: Answer) {
  const server = createServer(async (request, response) => {
    const path = request.url!.slice('/t'.length)
    await answer(Object.assign(request, { path }), response)
    if (!request.complete) request.resume()
  })
  servers.push(server)
  await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready))
  const { port } = server.address() as AddressInfo
  return {
    folder: await mkdtemp(join(root, 'stage-')),
    url: `http://127.0.0.1:${port}/t`,
  }
}

/** A line as Flare answers the commands: on a line of its own. */
const say = (response: ServerResponse, line: string, status = 200) =>
  response
    .writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' })
    .end(`\n${line}\n`)

/** The fields of a form, and the file in it with the headers it came with. */
async function readForm(request: IncomingMessage) {
  const body = new Uint8Array(await buffer(request))
  const form = await new Response(body, {
    headers: { 'Content-Type': request.headers['content-type']! },
  }).formData()
  const file = form.get('file')
  const fields: Record<string, string> = {}
  for (const [name, value] of form)
    if (typeof value === 'string') fields[name] = value
  return { fields, file: file instanceof File ? file : null }
}

suite.concurrent('the command that uploads', () => {
  /**
   * A receiver of files. `take` may answer a part itself, as a server or a
   * proxy that refuses it would, by returning true.
   */
  async function receiver({
    partBytes = () => MiB,
    take = () => false,
  }: {
    partBytes?: (fields: Record<string, string>) => number
    take?: (part: number, response: ServerResponse) => unknown
  } = {}) {
    const files: Record<string, Buffer> = {}
    const parts = new Map<string, Buffer>()
    const forms: Record<string, string>[] = []
    const sent: string[] = []
    let live = 0
    let most = 0
    const at = await stage(async (request, response) => {
      if (request.method === 'PUT') {
        const part = request.path.slice('/parts/'.length)
        sent.push(part)
        most = Math.max(most, ++live)
        response.once('close', () => live--)
        const bytes = await buffer(request)
        if (await take(Number(part.split('/')[1]), response)) return
        parts.set(part, bytes)
        return response.writeHead(204).end()
      }
      const { fields, file } = await readForm(request)
      forms.push(fields)
      const done = (path: string) =>
        say(
          response,
          `uploaded https://flare.test/alex/${forms.length} id-1`
        ) && path
      if (file) {
        files[fields.path] = Buffer.from(await file.arrayBuffer())
        return done(fields.path)
      }
      // One session for each part size, as Flare keeps them.
      const bytes = partBytes(fields)
      const size = Number(fields.size)
      const names = Array.from(
        { length: Math.ceil(size / bytes) },
        (_, index) => `${bytes}/${index + 1}`
      )
      const missing = names.filter((name) => !parts.has(name))
      const arrived = names.reduce(
        (sum, name) => sum + (parts.get(name)?.length ?? 0),
        0
      )
      if (missing.length)
        return say(response, `parts ${arrived} ${bytes} ${missing.join(' ')}`)
      files[fields.path] = Buffer.concat(names.map((name) => parts.get(name)!))
      return done(fields.path)
    })
    return {
      ...at,
      files,
      forms,
      sent,
      most: () => most,
      upload: (...paths: string[]) =>
        runCommand(uploadCommand(at.url), paths, at.folder),
    }
  }

  it('sends files of every name whole, each under its path and with what is in it', async () => {
    const to = await receiver()
    const tree = Object.fromEntries(
      [...ODD_NAMES, 'back\\slash.txt'].flatMap((name) => [
        [`holiday $1/${name}`, `in ${name}`],
        [`holiday $1/${name}.d/${name}`, `below ${name}`],
      ])
    )
    await writeTree(to.folder, { ...tree, 'holiday $1/empty': '' })
    const ran = await to.upload('holiday $1')
    expect(ran).toMatchObject({
      code: 0,
      errors: '',
      summary: `${Object.keys(tree).length + 1} uploaded, 0 skipped, 0 failed`,
    })
    expect(to.files).toEqual(await readTree(to.folder))
    // Each line ends in the path it speaks of.
    expect(
      ran.files.map((line) => /^uploaded \S+ \S+ (.*)$/.exec(line)?.[1]).sort()
    ).toEqual([...Object.keys(tree), 'holiday $1/empty'].sort())
  })

  it('takes files and folders side by side, by relative and absolute paths, and names each from its own folder', async () => {
    const to = await receiver()
    await writeTree(to.folder, {
      'a/one.txt': '1',
      'a/b/two.txt': '2',
      'c/three.txt': '3',
      '-dash.txt': '4',
    })
    const ran = await to.upload(
      'a/b',
      './a/one.txt',
      join(to.folder, 'c'),
      '-dash.txt'
    )
    expect(ran).toMatchObject({
      code: 0,
      summary: '4 uploaded, 0 skipped, 0 failed',
    })
    expect(Object.keys(to.files).sort()).toEqual([
      '-dash.txt',
      'b/two.txt',
      'c/three.txt',
      'one.txt',
    ])
  })

  it('names a file by its size and a checksum of its contents, and claims no type for it', async () => {
    let type: string | undefined
    let name: string | undefined
    const forms: Record<string, string>[] = []
    const at = await stage(async (request, response) => {
      const { fields, file } = await readForm(request)
      forms.push(fields)
      type = file?.type
      name = file?.name
      say(response, 'uploaded https://flare.test/alex/a id-1')
    })
    await writeTree(at.folder, { 'a.png': 'one', 'b.png': 'one', 'c.png': '2' })
    await runCommand(
      uploadCommand(at.url),
      ['a.png', 'b.png', 'c.png'],
      at.folder
    )
    // A type of its own would be taken for the sender's word.
    expect({ type, name }).toEqual({
      type: 'application/octet-stream',
      name: 'file',
    })
    const [a, b, c] = forms.toSorted((x, y) => (x.path < y.path ? -1 : 1))
    expect(a).toEqual({ path: 'a.png', size: '3', key: expect.any(String) })
    expect(b.key).toBe(a.key)
    expect(c.key).not.toBe(a.key)
  })

  it('sends a large file in parts of the size it is told, four side by side, each once', async () => {
    let arrived = 0
    let open = () => {}
    const four = new Promise<void>((resolve) => (open = resolve))
    const to = await receiver({
      // None is answered before four are here, so fewer would wait for ever.
      async take() {
        if (++arrived === 4) open()
        await four
      },
    })
    const big = randomBytes(10 * MiB + 1)
    await writeTree(to.folder, { 'big file.bin': big })
    const ran = await to.upload('big file.bin')
    expect(ran).toMatchObject({
      code: 0,
      files: ['uploaded https://flare.test/alex/2 id-1 big file.bin'],
      summary: '1 uploaded, 0 skipped, 0 failed',
    })
    expect(to.files['big file.bin'].equals(big)).toBe(true)
    expect(to.sent.length).toBe(11)
    expect(new Set(to.sent).size).toBe(11)
    expect(to.most()).toBe(4)
    // How far it is goes where a person looks, not into what a script reads.
    expect(ran.errors).toBe('big file.bin: 0%\n')
  })

  it('sends a part again that the server failed', async () => {
    let failures = 1
    const to = await receiver({
      partBytes: () => 6 * MiB,
      take: (part, response) =>
        part === 2 &&
        failures-- > 0 &&
        response.writeHead(503).end('<html>Service Unavailable</html>'),
    })
    const big = randomBytes(11 * MiB)
    await writeTree(to.folder, { 'big.bin': big })
    const ran = await to.upload('big.bin')
    expect(ran).toMatchObject({
      code: 0,
      summary: '1 uploaded, 0 skipped, 0 failed',
    })
    expect(to.files['big.bin'].equals(big)).toBe(true)
    expect(to.sent.toSorted()).toEqual([
      `${6 * MiB}/1`,
      `${6 * MiB}/2`,
      `${6 * MiB}/2`,
    ])
  })

  it('asks for smaller parts once a proxy refuses the size of these, and sends those', async () => {
    const to = await receiver({
      partBytes: ({ small }) => (small ? 4 * MiB : 8 * MiB),
      take: (part, response) =>
        to.sent.some((name) => name === `${8 * MiB}/${part}`) &&
        !to.forms.some(({ small }) => small) &&
        response.writeHead(413).end('<html>Request Entity Too Large</html>'),
    })
    const big = randomBytes(11 * MiB)
    await writeTree(to.folder, { 'big.bin': big })
    const ran = await to.upload('big.bin')
    expect(ran).toMatchObject({
      code: 0,
      summary: '1 uploaded, 0 skipped, 0 failed',
    })
    expect(to.files['big.bin'].equals(big)).toBe(true)
    // It said so only once nothing had arrived.
    expect(to.forms.map(({ small }) => small)).toEqual([
      undefined,
      undefined,
      '1',
      '1',
    ])
  })

  it('gives up on a file whose parts never arrive, and says that the same command carries on', async () => {
    const to = await receiver({
      partBytes: () => 6 * MiB,
      take: (_part, response) => response.writeHead(400).end(),
    })
    await writeTree(to.folder, {
      'big.bin': randomBytes(11 * MiB),
      'small.txt': 'small',
    })
    const ran = await to.upload('big.bin', 'small.txt')
    expect(ran).toMatchObject({
      code: 1,
      files: [
        'failed (it did not get through: try the same command again) big.bin',
        expect.stringMatching(/^uploaded \S+ id-1 small\.txt$/),
      ],
      summary: '1 uploaded, 0 skipped, 1 failed',
    })
  })

  it('goes on with the other files when one is refused, gives the reason and fails', async () => {
    const at = await stage(async (request, response) => {
      const { fields } = await readForm(request)
      if (fields.path === 'b.txt')
        say(response, 'failed (Storage quota exceeded.)', 413)
      else say(response, 'uploaded https://flare.test/alex/a id-1')
    })
    await writeTree(at.folder, { 'a.txt': 'a', 'b.txt': 'b', 'c.txt': 'c' })
    expect(
      await runCommand(
        uploadCommand(at.url),
        ['a.txt', 'b.txt', 'gone.txt', 'c.txt'],
        at.folder
      )
    ).toMatchObject({
      code: 1,
      files: [
        'failed (Storage quota exceeded.) b.txt',
        'failed (this file cannot be read) gone.txt',
        'uploaded https://flare.test/alex/a id-1 a.txt',
        'uploaded https://flare.test/alex/a id-1 c.txt',
      ],
      summary: '2 uploaded, 0 skipped, 2 failed',
    })
  })

  it('reads the answer though a proxy failed the first try with a page that ends in the middle of a line', async () => {
    let failures = 1
    const at = await stage(async (request, response) => {
      await buffer(request)
      if (failures-- > 0)
        response.writeHead(502).end('<html>Bad Gateway</html>')
      else say(response, 'uploaded https://flare.test/alex/a id-1')
    })
    await writeTree(at.folder, { 'a.txt': 'a' })
    expect(
      await runCommand(uploadCommand(at.url), ['a.txt'], at.folder)
    ).toMatchObject({
      code: 0,
      files: ['uploaded https://flare.test/alex/a id-1 a.txt'],
    })
  })

  it('skips a link inside a folder and says so, and follows one it is given', async () => {
    const to = await receiver()
    await writeTree(to.folder, { 'outside.txt': 'private', 'album/a.txt': 'a' })
    await symlink(join(to.folder, 'outside.txt'), join(to.folder, 'album/link'))
    await symlink(join(to.folder, 'album'), join(to.folder, 'shortcut'))
    expect(await to.upload('shortcut')).toMatchObject({
      code: 0,
      files: [
        'skipped (a link) shortcut/link',
        expect.stringMatching(/^uploaded \S+ id-1 shortcut\/a\.txt$/),
      ],
      summary: '1 uploaded, 1 skipped, 0 failed',
    })
    expect(Object.keys(to.files)).toEqual(['shortcut/a.txt'])
  })

  it('sends nothing from outside a folder that holds a name with a line break', async () => {
    const to = await receiver()
    // Read line by line, the second half of this path is one of its own.
    const outside = join(to.folder, 'private.txt')
    await writeTree(to.folder, {
      'private.txt': 'private',
      'album/a.txt': 'a',
      [`album/x\n${outside}`]: 'in the album',
    })
    const ran = await to.upload('album')
    expect(ran).toMatchObject({
      code: 1,
      summary: '1 uploaded, 0 skipped, 1 failed',
    })
    expect(ran.files).toContain('failed (a line break in a name) album')
    expect(to.files).toEqual({ 'album/a.txt': Buffer.from('a') })
  })

  it('gives up though every answer says that a different amount arrived', async () => {
    let asked = 0
    const at = await stage(async (request, response) => {
      await buffer(request)
      if (request.method === 'PUT') return response.writeHead(400).end()
      say(response, `parts ${(asked++ % 2) * 5} ${6 * MiB} s/1 s/2`)
    })
    await writeTree(at.folder, { 'big.bin': randomBytes(11 * MiB) })
    expect(
      await runCommand(uploadCommand(at.url), ['big.bin'], at.folder)
    ).toMatchObject({
      code: 1,
      files: [
        'failed (it did not get through: try the same command again) big.bin',
      ],
    })
    expect(asked).toBeLessThan(12)
  })

  it('runs nothing an answer says and expands nothing in it', async () => {
    const at = await stage(async (request, response) => {
      await buffer(request)
      if (request.method === 'PUT') return response.writeHead(400).end()
      say(response, 'parts a[$(>owned)] b[$(>owned)] * s/a[$(>owned)] ../s/*')
    })
    await writeTree(at.folder, { 'big.bin': randomBytes(11 * MiB) })
    expect(
      await runCommand(uploadCommand(at.url), ['big.bin'], at.folder)
    ).toMatchObject({ code: 1, summary: '0 uploaded, 0 skipped, 1 failed' })
    expect(await readdir(at.folder)).toEqual(['big.bin'])
  })

  it('reads the answer beside what the settings of curl add to it', async () => {
    const to = await receiver()
    await writeTree(to.folder, {
      '.curlrc': 'write-out = "%{http_code}\\n"\n',
      'big.bin': randomBytes(11 * MiB),
    })
    expect(await to.upload('big.bin')).toMatchObject({
      code: 0,
      files: [expect.stringMatching(/^uploaded \S+ id-1 big\.bin$/)],
    })
  })

  it('fails when there was nothing to send', async () => {
    const to = await receiver()
    await writeTree(to.folder, { 'empty/x': '' })
    await rm(join(to.folder, 'empty/x'))
    expect(await to.upload('empty')).toMatchObject({
      code: 1,
      files: [],
      summary: '0 uploaded, 0 skipped, 0 failed',
    })
    expect(to.forms).toEqual([])
  })
})

/** The hidden folder in which files arrive. */
const WORK = '.flare..part'
/** When every file a sender lists was uploaded. */
const UPLOADED = new Date('2026-03-04T05:06:07.890Z')

suite.concurrent('the command that downloads', () => {
  /**
   * A sender of these files, by their paths, with IDs from `id0` in their
   * order. `send` may answer for a file itself, by returning true, and `cut`
   * is what the list of them loses at its end.
   */
  async function sender(
    files: Record<string, string | Buffer>,
    {
      send = () => false,
      cut = '',
    }: {
      send?: (path: string, response: ServerResponse, bytes: Buffer) => unknown
      cut?: string
    } = {}
  ) {
    const paths = Object.keys(files)
    const ranges: Record<string, (string | undefined)[]> = {}
    const at = await stage((request, response) => {
      if (!request.path) {
        // Without this Flare answers JSON, for a reader and not a shell.
        if (request.headers.accept !== 'text/plain')
          return response.writeHead(406).end()
        const list = paths.map((path, index) =>
          listLine({
            id: `id${index}`,
            bytes: Buffer.from(files[path]).length,
            uploadedAt: UPLOADED,
            path,
          })
        )
        const whole = `\n${list.join('')}end\n`
        return response.end(whole.slice(0, whole.length - cut.length))
      }
      const path = paths[Number(request.path.slice('/files/id'.length))]
      const { range } = request.headers
      ;(ranges[path] ??= []).push(range)
      const bytes = Buffer.from(files[path])
      if (send(path, response, bytes)) return
      const from = Number(/^bytes=(\d+)-$/.exec(range ?? '')?.[1] ?? 0)
      if (range)
        response.writeHead(206, {
          'Content-Range': `bytes ${from}-${bytes.length - 1}/${bytes.length}`,
        })
      response.end(bytes.subarray(from))
    })
    return {
      ...at,
      ranges,
      save: (folder = 'saved') =>
        runCommand(downloadCommand(at.url), [folder], at.folder),
      saved: () => readTree(join(at.folder, 'saved')),
    }
  }
  /** Files by path, as they are read back. */
  const bytesOf = (files: Record<string, string | Buffer>) =>
    Object.fromEntries(
      Object.entries(files).map(([path, content]) => [
        path,
        Buffer.from(content),
      ])
    )

  it('saves files of every name in their folders, whole', async () => {
    const files = {
      ...Object.fromEntries(
        [...ODD_NAMES, 'back\\slash.txt'].flatMap((name) => [
          [name, `at the top: ${name}`],
          [`some folder/${name}.d/${name}`, `below: ${name}`],
        ])
      ),
      'some folder/empty': '',
      'photo.png': randomBytes(100_000),
    }
    const from = await sender(files)
    const ran = await from.save()
    const count = Object.keys(files).length
    expect(ran).toMatchObject({
      code: 0,
      errors: '',
      summary: `${count} saved, 0 already there, 0 failed`,
    })
    expect(ran.files).toEqual(
      Object.keys(files)
        .map((path) => `saved ${path}`)
        .sort()
    )
    // Nothing else is left behind, such as a part of a file.
    expect(await from.saved()).toEqual(bytesOf(files))
    expect(await readdir(join(from.folder, 'saved'))).not.toContain(WORK)
  })

  it('gives each file the time it was uploaded, and asks for nothing it saved before', async () => {
    const from = await sender({ 'a/one.txt': '1', 'two.txt': '2' })
    await from.save()
    const { mtime } = await stat(join(from.folder, 'saved/a/one.txt'))
    expect(mtime).toEqual(new Date('2026-03-04T05:06:07Z'))
    expect(await from.save('saved/')).toMatchObject({
      code: 0,
      files: ['kept a/one.txt', 'kept two.txt'],
      summary: '0 saved, 2 already there, 0 failed',
    })
    expect(Object.values(from.ranges)).toEqual([[undefined], [undefined]])
  })

  it('leaves another file of the same name alone, and saves this one beside it with its ID in front', async () => {
    const from = await sender({
      'a/one.txt': 'theirs',
      'two.txt': 'same',
      'three.txt': '3',
    })
    await writeTree(from.folder, {
      // Of another size, and of the same size but from another time.
      'saved/a/one.txt': 'mine',
      'saved/two.txt': 'SAME',
      // A folder where a file goes.
      'saved/three.txt/x': 'x',
    })
    expect(await from.save()).toMatchObject({
      code: 0,
      files: [
        'saved a/id0 one.txt',
        'saved id1 two.txt',
        'saved id2 three.txt',
      ],
    })
    const all = bytesOf({
      'a/one.txt': 'mine',
      'a/id0 one.txt': 'theirs',
      'two.txt': 'SAME',
      'id1 two.txt': 'same',
      'three.txt/x': 'x',
      'id2 three.txt': '3',
    })
    expect(await from.saved()).toEqual(all)
    // The next run knows them again.
    expect(await from.save()).toMatchObject({
      code: 0,
      summary: '0 saved, 3 already there, 0 failed',
    })
    expect(await from.saved()).toEqual(all)
  })

  it('carries on with the most an earlier run left of a file, and clears away the rest', async () => {
    const big = randomBytes(300_000)
    const from = await sender({ 'big.bin': big, 'whole.bin': big })
    await writeTree(from.folder, {
      [`saved/${WORK}/id0.1234`]: big.subarray(0, 40_000),
      [`saved/${WORK}/id0.12345`]: big.subarray(0, 120_000),
      [`saved/${WORK}/id1.12345`]: big,
      [`saved/${WORK}/id9.12345`]: 'of a file that is no longer listed',
      // The list of a run that was killed: no process has this number.
      [`saved/${WORK}/0.99999999`]: 'file/id0/',
    })
    const lately = Date.now() / 1000 - 3 * 24 * 60 * 60
    await utimes(join(from.folder, 'saved', WORK, 'id9.12345'), lately, lately)
    expect(await from.save()).toMatchObject({
      code: 0,
      files: ['saved big.bin', 'saved whole.bin'],
    })
    expect(from.ranges).toEqual({ 'big.bin': ['bytes=120000-'] })
    expect(await from.saved()).toEqual({ 'big.bin': big, 'whole.bin': big })
    expect(await readdir(join(from.folder, 'saved'))).not.toContain(WORK)
  })

  it('starts a file over when a proxy sends none from its middle', async () => {
    const big = randomBytes(300_000)
    const from = await sender(
      { 'big.bin': big },
      { send: (_path, response, bytes) => response.end(bytes) }
    )
    await writeTree(from.folder, {
      [`saved/${WORK}/id0.12345`]: big.subarray(0, 120_000),
    })
    expect(await from.save()).toMatchObject({
      code: 0,
      files: ['saved big.bin'],
    })
    expect(from.ranges['big.bin']).toEqual(['bytes=120000-', undefined])
    expect(await from.saved()).toEqual({ 'big.bin': big })
  })

  it('saves every file once when it runs twice at the same time', async () => {
    const files = Object.fromEntries(
      Array.from({ length: 12 }, (_, i) => [`${i}.bin`, randomBytes(50_000)])
    )
    const from = await sender(files)
    const ran = await Promise.all([from.save(), from.save()])
    expect(ran.map(({ code }) => code)).toEqual([0, 0])
    expect(await from.saved()).toEqual(files)
    expect(await readdir(join(from.folder, 'saved'))).not.toContain(WORK)
  })

  it('carries on with a file whose connection broke off', async () => {
    const big = randomBytes(300_000)
    let broken = false
    const from = await sender(
      { 'big.bin': big },
      {
        send(_path, response, bytes) {
          if (broken) return false
          broken = true
          response.writeHead(200, { 'Content-Length': bytes.length })
          response.write(bytes.subarray(0, 100_000), () => response.destroy())
          return true
        },
      }
    )
    expect(await from.save()).toMatchObject({
      code: 0,
      files: ['saved big.bin'],
    })
    expect(from.ranges['big.bin']).toHaveLength(2)
    expect(from.ranges['big.bin'][1]).toMatch(/^bytes=[1-9]\d*-$/)
    expect(await from.saved()).toEqual({ 'big.bin': big })
  })

  it('asks once for a file that is gone, saves the others and fails', async () => {
    const from = await sender(
      { 'a.txt': 'a', 'gone.txt': 'gone', 'c.txt': 'c' },
      {
        send: (path, response) =>
          path === 'gone.txt' && response.writeHead(404).end('Not found'),
      }
    )
    expect(await from.save()).toMatchObject({
      code: 1,
      files: ['failed gone.txt', 'saved a.txt', 'saved c.txt'],
      summary: '2 saved, 0 already there, 1 failed',
    })
    expect(from.ranges['gone.txt']).toHaveLength(1)
    expect(await from.saved()).toEqual(bytesOf({ 'a.txt': 'a', 'c.txt': 'c' }))
  })

  it('saves nothing under a path that leads out of the folder', async () => {
    const from = await sender({
      '../out.txt': 'out',
      'a/../../out.txt': 'out',
      './b.txt': 'b',
      'fine.txt': 'fine',
    })
    expect(await from.save()).toMatchObject({
      code: 1,
      files: [
        'failed ../out.txt',
        'failed ./b.txt',
        'failed a/../../out.txt',
        'saved fine.txt',
      ],
    })
    expect(await readTree(from.folder)).toEqual(
      bytesOf({ 'saved/fine.txt': 'fine' })
    )
  })

  const CUT_OFF =
    'failed: the list of files did not arrive whole; the URL may have expired'

  it.each([
    ['at the end of a line', 'end\n'],
    ['in the middle of one', '.txt\nend\n'],
  ])('saves nothing when the list breaks off %s', async (_where, cut) => {
    const from = await sender({ 'a.txt': 'a', 'report.txt': 'report' }, { cut })
    expect(await from.save()).toMatchObject({ code: 1, summary: CUT_OFF })
    // None is saved under half its name.
    expect(await readdir(join(from.folder, 'saved'))).toEqual([])
  })

  it('fails for a URL that is no longer there', async () => {
    const at = await stage((_request, response) =>
      response.writeHead(404).end('{"error":"Not found"}')
    )
    expect(
      await runCommand(downloadCommand(at.url), ['saved'], at.folder)
    ).toMatchObject({ code: 1, files: [], summary: CUT_OFF })
  })

  it('fails when nothing can be saved in the folder', async () => {
    const from = await sender({ 'a.txt': 'a' })
    await writeFile(join(from.folder, 'saved'), 'a file')
    expect(await from.save()).toMatchObject({
      code: 1,
      files: [],
      summary: 'failed: this folder cannot be written to',
    })
    expect(from.ranges).toEqual({})
  })
})
