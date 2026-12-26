// The part of scripts/docker/verify.mjs that runs in the container, with the
// image's own bun and packages. It answers one JSON request a line:
//
//   { id, look: base64 }     an image's size and the colour in each corner,
//                            read with the image's sharp
//   { id, ffmpeg: path }     what the image's ffmpeg says about a video
//   { id, model: path }      what the image's onnxruntime says about a model
//   { id, process: name, origin }  whether Flare runs a process by that name
//   { id, bytecode: true }   how much of the server Bun has as bytecode, null
//                            outside the image
//
// and prints a line for every message and webhook Flare sends to the ports it
// names in its first line.
import { execFile, spawnSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { createServer as createHttpServer } from 'node:http'
import { createServer } from 'node:net'
import { createInterface } from 'node:readline'
import { promisify } from 'node:util'

// Outside a container, Flare is the folder this was started from.
const APP = existsSync('/app/dist') ? '/app' : process.cwd()

// Imported as Flare does it: the image has no files of theirs for require().
const load = async (name) => (await import(Bun.resolveSync(name, APP))).default
const run = promisify(execFile)
const say = (message) => process.stdout.write(`${JSON.stringify(message)}\n`)

/** How far from a corner, as a part of the image, its colour is read. */
const INSET = 0.25

async function look(base64) {
  const sharp = await load('sharp')
  const { data, info } = await sharp(Buffer.from(base64, 'base64'))
    .removeAlpha()
    .toColourspace('srgb')
    .raw()
    .toBuffer({ resolveWithObject: true })
  const colour = (x, y) => {
    const at =
      Math.floor(y * info.height) * info.width + Math.floor(x * info.width)
    return [...data.subarray(at * 3, at * 3 + 3)]
  }
  return {
    width: info.width,
    height: info.height,
    corners: [
      colour(INSET, INSET),
      colour(1 - INSET, INSET),
      colour(INSET, 1 - INSET),
      colour(1 - INSET, 1 - INSET),
    ],
  }
}

function ffmpeg(path) {
  const { status, signal, error, stderr } = spawnSync(
    'ffmpeg',
    [
      ...['-nostdin', '-hide_banner', '-loglevel', 'error', '-i', path],
      ...['-frames:v', '1', '-an', '-f', 'image2pipe', '-c:v', 'png', 'pipe:1'],
    ],
    { timeout: 10_000, maxBuffer: 64 * 1024 ** 2 }
  )
  if (error) return `it can't be started: ${error.message}`
  const said = stderr.toString().trim().split('\n').slice(0, 3).join(' / ')
  if (status === 0 && !said) return 'it reads this video'
  return `it ends with ${signal ?? `status ${status}`}: ${said}`
}

async function model(path) {
  const ort = await load('onnxruntime-node')
  await ort.InferenceSession.create(path)
  return 'it loads this model'
}

/**
 * Whether Flare has started a process with `name` in its command. The address
 * it was given tells its processes from those of another Flare that share
 * this /proc.
 */
function running(name, origin) {
  return readdirSync('/proc').some((pid) => {
    if (!/^\d+$/.test(pid)) return false
    try {
      return (
        readFileSync(`/proc/${pid}/cmdline`, 'latin1').includes(name) &&
        readFileSync(`/proc/${pid}/environ`, 'latin1').includes(origin)
      )
    } catch {
      // It ended, or belongs to someone else.
      return false
    }
  })
}

/**
 * How many files the server and an empty program start from bytecode, and how
 * many Bun has to parse. In the image the server stops by itself, because its
 * port is taken. Anywhere else it would keep running, and isn't compiled.
 */
async function bytecode() {
  if (APP !== '/app') return null
  const [server, nothing] = await Promise.all(
    [[`${APP}/dist/server/index.mjs`], ['-e', '0']].map(async (args) => {
      const { stdout, stderr } = await run('bun', args, {
        env: { ...process.env, BUN_JSC_verboseDiskCache: '1' },
        timeout: 20_000,
      }).catch((error) => {
        // The server's exit status. Anything else, like the timeout, isn't one.
        if (typeof error.code === 'number') return error
        throw error
      })
      const count = (word) =>
        `${stdout}${stderr}`.split(`[Disk Cache] Cache ${word}`).length - 1
      return { cached: count('hit'), parsed: count('miss') }
    })
  )
  return { server, nothing }
}

/** Takes any mail and prints it. */
const mail = createServer((socket) => {
  let waiting = ''
  let body = null
  const recipients = []
  socket.write('220 verify ESMTP\r\n')
  socket.on('error', () => {})
  socket.on('data', (chunk) => {
    waiting += chunk
    for (;;) {
      const end = waiting.indexOf(body === null ? '\r\n' : '\r\n.\r\n')
      if (end < 0) return
      const part = waiting.slice(0, end)
      waiting = waiting.slice(end + (body === null ? 2 : 5))
      if (body !== null) {
        body = null
        say({ mail: { recipients, text: part } })
        socket.write('250 taken\r\n')
      } else if (/^DATA$/i.test(part)) {
        body = ''
        socket.write('354 go on\r\n')
      } else if (/^QUIT$/i.test(part)) socket.end('221 bye\r\n')
      else {
        if (/^RCPT TO:/i.test(part)) recipients.push(part.slice(8))
        socket.write('250 verify\r\n')
      }
    }
  })
})

/** Takes any webhook and prints it. */
const hooks = createHttpServer((request, response) => {
  let body = ''
  request.on('data', (chunk) => (body += chunk))
  request.on('end', () => {
    say({ webhook: { headers: request.headers, body } })
    response.end('taken')
  })
})

const listen = (server) =>
  new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve(server.address().port))
  })

function folder(path) {
  if (!existsSync(path)) return 'missing'
  return (statSync(path).mode & 0o7777).toString(8)
}

const requests = createInterface({ input: process.stdin })
requests.on('line', async (line) => {
  const request = JSON.parse(line)
  try {
    const answer = request.look
      ? await look(request.look)
      : request.ffmpeg
        ? ffmpeg(request.ffmpeg)
        : request.model
          ? await model(request.model)
          : request.bytecode
            ? await bytecode()
            : running(request.process, request.origin)
    say({ id: request.id, answer })
  } catch (error) {
    say({ id: request.id, error: error?.message ?? String(error) })
  }
})
requests.on('close', () => process.exit(0))

const [mailPort, webhookPort] = await Promise.all([listen(mail), listen(hooks)])
say({
  ready: {
    mailPort,
    webhookPort,
    runtime: `bun ${process.versions.bun} on ${process.arch}`,
    user: `${process.getuid()}:${process.getgid()}`,
    tmp: folder('/tmp'),
  },
})
