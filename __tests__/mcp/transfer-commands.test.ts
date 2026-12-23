import { randomBytes } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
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

import { downloadCommand } from '@/lib/mcp/download-command'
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
      if (missing.length)
        return say(response, `parts 0 ${bytes} ${missing.join(' ')}`)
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
      summary: `${Object.keys(tree).length + 1} uploaded, 0 failed`,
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
    expect(ran).toMatchObject({ code: 0, summary: '4 uploaded, 0 failed' })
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
      summary: '1 uploaded, 0 failed',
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
    expect(ran).toMatchObject({ code: 0, summary: '1 uploaded, 0 failed' })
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
    expect(ran).toMatchObject({ code: 0, summary: '1 uploaded, 0 failed' })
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
      summary: '1 uploaded, 1 failed',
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
      summary: '2 uploaded, 2 failed',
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

  it('fails when there was nothing to send', async () => {
    const to = await receiver()
    await writeTree(to.folder, { 'empty/x': '' })
    await rm(join(to.folder, 'empty/x'))
    expect(await to.upload('empty')).toMatchObject({
      code: 1,
      files: [],
      summary: '0 uploaded, 0 failed',
    })
    expect(to.forms).toEqual([])
  })
})

suite.concurrent('the command that downloads', () => {
  /**
   * A sender of these files, by their paths. `send` may answer for a file
   * itself, by returning true, and `cut` is what the list of them loses at
   * its end.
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
        const list = paths.map((path, index) => `file id${index} ${path}\n`)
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
  })

  it('touches nothing that is there already, and asks for nothing it has', async () => {
    const from = await sender({ 'a/one.txt': 'theirs', 'two.txt': '2' })
    await writeTree(from.folder, { 'saved/a/one.txt': 'mine' })
    expect(await from.save('saved/')).toMatchObject({
      code: 0,
      files: ['kept a/one.txt', 'saved two.txt'],
      summary: '1 saved, 1 already there, 0 failed',
    })
    expect(await from.saved()).toEqual(
      bytesOf({ 'a/one.txt': 'mine', 'two.txt': '2' })
    )
    expect(Object.keys(from.ranges)).toEqual(['two.txt'])
  })

  it('carries on with what an earlier run left of a file', async () => {
    const big = randomBytes(300_000)
    const from = await sender({ 'big.bin': big })
    await writeTree(from.folder, {
      'saved/.id0.12345.part': big.subarray(0, 120_000),
    })
    expect(await from.save()).toMatchObject({
      code: 0,
      files: ['saved big.bin'],
    })
    expect(from.ranges['big.bin']).toEqual(['bytes=120000-'])
    expect(await from.saved()).toEqual({ 'big.bin': big })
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

  it.each([
    ['at the end of a line', 'end\n', ['a.txt', 'report.txt']],
    ['in the middle of one', '.txt\nend\n', ['a.txt']],
  ])(
    'saves the files it was told of and fails when the list of them breaks off %s',
    async (_where, cut, told) => {
      const files = { 'a.txt': 'a', 'report.txt': 'report' }
      const from = await sender(files, { cut })
      expect(await from.save()).toMatchObject({
        code: 1,
        files: [
          'failed: the list of files did not arrive whole; the URL may have expired',
          ...told.map((path) => `saved ${path}`),
        ],
        summary: `${told.length} saved, 0 already there, 0 failed`,
      })
      // None is saved under half its name.
      expect(Object.keys(await from.saved()).sort()).toEqual(told)
    }
  )

  it('fails for a URL that is no longer there', async () => {
    const at = await stage((_request, response) =>
      response.writeHead(404).end('{"error":"Not found"}')
    )
    expect(
      await runCommand(downloadCommand(at.url), ['saved'], at.folder)
    ).toMatchObject({
      code: 1,
      files: [
        'failed: the list of files did not arrive whole; the URL may have expired',
      ],
      summary: '0 saved, 0 already there, 0 failed',
    })
  })
})
