// Checks what a freshly started Flare can do with the programs, libraries and
// packages in its image. A smaller image can lose a video codec or an image
// format and still start, and Flare then answers without a picture instead of
// failing. Runs in Docker Test for amd64 and arm64:
//
//   node scripts/docker/verify.mjs http://localhost:3000 \
//     --exec 'docker exec -i --user nextjs flare-test'
//
// The database must be empty: the check completes setup with the account
// below. The container needs the toy models in scripts/docker/verify, which
// stand in for the ones Flare would download, and to be allowed to send a
// webhook to itself:
//
//   -v "$PWD/scripts/docker/verify:/verify:ro"
//   -e FLARE_OCR_MODEL_DIR=/verify/models/ocr
//   -e FLARE_VISUAL_SEARCH_MODEL_DIR=/verify/models/visual
//   -e FLARE_WEBHOOK_ALLOW_PRIVATE_NETWORK=true
import { createHmac } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { setTimeout as sleep } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { inflateRawSync } from 'node:zlib'

import { browse } from './verify/browser.mjs'
import { enter } from './verify/container.mjs'
import { COLOURS, QUADRANTS, WORD } from './verify/scene.mjs'

const { values: options, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    exec: { type: 'string' },
    /** Where scripts/docker/verify is in the container. */
    mount: { type: 'string', default: '/verify' },
    email: { type: 'string', default: 'admin@docker.test' },
    password: { type: 'string', default: 'docker-test-disposable-password' },
  },
})
if (!positionals[0] || !options.exec) {
  console.error(
    "Usage: node scripts/docker/verify.mjs URL --exec 'docker exec -i --user nextjs CONTAINER'"
  )
  process.exit(2)
}
const origin = new URL(positionals[0]).origin
const { request, json, send, signIn, upload } = browse(origin)
const container = enter(options.exec, options.mount)

const started = performance.now()
/** A check that hasn't finished by then has failed. */
const LIMIT_MS = 45_000
/** How far a colour may be off after a lossy format and a resize. */
const TOLERANCE = 14

const failures = []

/**
 * Runs one check and prints its line. `needs` names what in the image it
 * depends on, for whoever reads the failure. Answers what the check found, or
 * undefined when it failed.
 */
async function check(name, needs, run) {
  let timer
  const seconds = () => ((performance.now() - started) / 1000).toFixed(1)
  try {
    const found = await Promise.race([
      run(),
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`no answer in ${LIMIT_MS / 1000} s`)),
          LIMIT_MS
        )
      }),
    ])
    console.log(
      `ok    ${name.padEnd(22)} ${found?.summary ?? found ?? ''} (${seconds()} s)`
    )
    return found ?? true
  } catch (error) {
    failures.push(name)
    const reason = error.message.trim().replace(/\s*\n\s*/g, ' / ')
    console.log(`FAIL  ${name.padEnd(22)} ${reason} (${seconds()} s)`)
    console.log(`      needs ${needs}`)
  } finally {
    clearTimeout(timer)
  }
}

function expect(condition, message) {
  if (!condition) throw new Error(message)
}

/** Asks until `run` answers something, a check's own limit aside. */
async function until(run, everyMs = 250) {
  for (;;) {
    const found = await run()
    if (found) return found
    await sleep(everyMs)
  }
}

const sample = (name) =>
  readFile(new URL(`./verify/samples/${name}`, import.meta.url))

/** That an image shows the scene the samples show, upright. */
function expectScene(image, width, height) {
  expect(
    image.width === width && image.height === height,
    `the picture is ${image.width}x${image.height}, not ${width}x${height}`
  )
  const wrong = QUADRANTS.filter((colour, corner) =>
    COLOURS[colour].some(
      (value, channel) =>
        Math.abs(value - image.corners[corner][channel]) > TOLERANCE
    )
  )
  expect(
    !wrong.length,
    `the corners are ${image.corners.map((colour) => `rgb(${colour})`).join(' ')}, not ${QUADRANTS.join(' ')}`
  )
}

/** A thumbnail, asked for again while Flare says it is busy. */
function thumbnail(id, width) {
  return until(async () => {
    const response = await request(
      `/api/files/${id}/thumbnail${width ? `?w=${width}` : ''}`
    )
    const bytes = Buffer.from(await response.arrayBuffer())
    if (response.status === 503) return null
    const { status, headers } = response
    return { status, headers, type: headers.get('content-type') ?? '', bytes }
  })
}

/** What a picture shows, read with the image's own sharp. */
const look = (bytes) => container.ask({ look: bytes.toString('base64') })

/** A 640x480 picture of the scene, resized for a card. */
function pictureCheck(name, file) {
  const needs = 'sharp and libvips (node_modules/sharp, node_modules/@img)'
  return check(`${name} thumbnail`, needs, async () => {
    const { id } = await file
    const made = await thumbnail(id, 256)
    expect(made.status === 200, `Flare answered ${made.status}`)
    expect(
      made.type === 'image/webp' && made.bytes.length < 1000,
      `Flare sent the original (${made.type}, ${made.bytes.length} bytes): sharp couldn't resize it`
    )
    expectScene(await look(made.bytes), 256, 192)
    return `256x192, colours and direction right`
  })
}

/** A video's frame, and the same resized for a card. */
function videoCheck(name, file, kind, width, height) {
  return check(`${name} frame`, `an ffmpeg that reads ${kind}`, async () => {
    const { id, name: stored } = await file
    const frame = await thumbnail(id)
    if (frame.status !== 200) {
      const reason = await container.ask({
        ffmpeg: `${options.mount}/samples/${stored}`,
      })
      throw new Error(
        `Flare answered "${frame.bytes}". The image's ffmpeg by itself: ${reason}`
      )
    }
    expectScene(await look(frame.bytes), width, height)
    const small = await thumbnail(id, 256)
    expectScene(
      await look(small.bytes),
      256,
      Math.round((256 * height) / width)
    )
    return `${width}x${height}, colours and direction right`
  })
}

/** What onnxruntime says about the toy models when Flare isn't involved. */
async function byHand(...models) {
  const said = await Promise.all(
    models.map((model) =>
      container
        .ask({ model: `${options.mount}/models/${model}` })
        .catch((error) => error.message)
    )
  )
  return `The image's onnxruntime by itself: ${[...new Set(said)].join('; ')}`
}

/** A ZIP's files, by name, from its central directory. */
function unzip(zip) {
  const end = zip.lastIndexOf(Buffer.from('PK\x05\x06', 'latin1'))
  expect(end >= 0, 'the ZIP has no end')
  const files = new Map()
  let at = zip.readUInt32LE(end + 16)
  for (let left = zip.readUInt16LE(end + 10); left > 0; left--) {
    const nameLength = zip.readUInt16LE(at + 28)
    const name = zip.toString('utf8', at + 46, at + 46 + nameLength)
    const start = zip.readUInt32LE(at + 42)
    const data =
      start + 30 + zip.readUInt16LE(start + 26) + zip.readUInt16LE(start + 28)
    const packed = zip.subarray(data, data + zip.readUInt32LE(at + 20))
    files.set(name, zip.readUInt16LE(at + 10) ? inflateRawSync(packed) : packed)
    at +=
      46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32)
  }
  return files
}

await check('start', 'the server and its database', async () => {
  // Docker already calls the container healthy, so it answers at once or
  // something is wrong with the address.
  let reason
  for (let left = 20; left > 0; left--) {
    try {
      await json('/api/health', { signedIn: false })
      return `${origin} answers`
    } catch (error) {
      reason = error
      await sleep(500)
    }
  }
  throw reason
})

const box = await check(
  'container',
  'bun, a writable /tmp, and the mount in the header of this script',
  async () => {
    const ready = await container.ready
    expect(
      ready.tmp === '1777',
      `/tmp must exist with mode 1777 for archives and exports, but is ${ready.tmp}`
    )
    return {
      ...ready,
      summary: `${ready.runtime} as ${ready.user}, /tmp is writable`,
    }
  }
)

const signedIn = await check(
  'setup and sign-in',
  'Prisma and its engine',
  async () => {
    await send('POST', '/api/setup', {
      admin: {
        name: 'Docker Test',
        email: options.email,
        password: options.password,
      },
      storage: {
        provider: 'local',
        s3: {
          bucket: '',
          region: '',
          accessKeyId: '',
          secretAccessKey: '',
          forcePathStyle: false,
        },
      },
      registrations: { enabled: false },
    })
    await signIn(options.email, options.password)
    await send('PATCH', '/api/settings', {
      settings: { general: { visualSearch: { enabled: true } } },
    })
    return `${options.email} is the administrator`
  }
)
if (!signedIn || !box) await finish()

const hook = await check('webhook created', 'encryption in bun', async () => {
  const { secret, webhook } = await send('POST', '/api/integrations', {
    action: 'create-webhook',
    name: 'verify',
    url: `http://127.0.0.1:${box.webhookPort}/`,
  })
  expect(secret, 'Flare gave no signing secret')
  return {
    secret,
    id: webhook.id,
    summary: 'to a listener in the container',
  }
})

// Everything at once: the pictures and videos are uploaded, and each check
// starts as soon as its file is there.
const files = Object.fromEntries(
  Object.entries({
    png: ['scene.png', 'image/png'],
    webp: ['scene.webp', 'image/webp'],
    avif: ['scene.avif', 'image/avif'],
    jpeg: ['turned.jpg', 'image/jpeg'],
    gif: ['moving.gif', 'image/gif'],
    svg: ['words.svg', 'image/svg+xml'],
    blocks: ['blocks.png', 'image/png'],
    plain: ['plain.png', 'image/png'],
    h264: ['h264.mp4', 'video/mp4'],
    hevc: ['hevc-turned.mov', 'video/quicktime'],
    vp9: ['vp9.webm', 'video/webm'],
    av1: ['av1.mp4', 'video/mp4'],
  }).map(([kind, [name, type]]) => {
    const file = sample(name).then((bytes) => upload(name, type, bytes))
    // Each check that uses the file reports this itself.
    file.catch(() => {})
    return [kind, file]
  })
)
const everyFile = () => Promise.all(Object.values(files))

const pictures = [
  pictureCheck('PNG', files.png),
  pictureCheck('WebP', files.webp),
  pictureCheck('AVIF', files.avif),
  pictureCheck('turned JPEG', files.jpeg),
]
const videos = [
  videoCheck('H.264', files.h264, 'H.264 in MP4', 640, 360),
  videoCheck('HEVC', files.hevc, '10-bit HEVC in MOV, turned', 360, 640),
  videoCheck('VP9', files.vp9, 'VP9 in WebM', 640, 360),
  videoCheck('AV1', files.av1, '10-bit AV1 in MP4', 640, 360),
]

await Promise.all([
  // Bun doesn't say when its bytecode is missing or doesn't fit. It parses the
  // code instead, and Flare only starts slower.
  check('bytecode', 'the server that is compiled into bun', async () => {
    const found = await container.ask({ bytecode: true })
    if (!found) return 'skipped, not a compiled image'
    const { server, nothing } = found
    expect(
      server.cached > nothing.cached && server.parsed === nothing.parsed,
      `Bun parsed ${server.parsed - nothing.parsed} files of the server and had bytecode for ${server.cached - nothing.cached}`
    )
    return `Bun had it for all ${server.cached - nothing.cached} files the server starts with`
  }),
  check('uploads', 'a writable uploads folder', async () => {
    return `${(await everyFile()).length} files`
  }),
  ...pictures,
  ...videos,

  // A browser draws these two, so they must arrive as they were sent. The
  // SVG's sandbox keeps it from running anything.
  check('GIF and SVG', 'nothing beyond Flare itself', async () => {
    for (const [kind, type] of [
      ['gif', 'image/gif'],
      ['svg', 'image/svg+xml'],
    ]) {
      const { id, name } = await files[kind]
      const sent = await thumbnail(id, 256)
      const policy = sent.headers.get('content-security-policy') ?? ''
      expect(
        sent.status === 200 &&
          sent.type.startsWith(type) &&
          policy.includes('sandbox'),
        `${name} was sent as ${sent.status} ${sent.type} with policy "${policy}"`
      )
      expect(
        sent.bytes.equals(await sample(name)),
        `${name} was changed on its way`
      )
    }
    return 'sent as they are, for the browser to draw'
  }),

  check(
    'thumbnail process',
    'bun as a program Flare can fork, and thumbnail-worker.mjs',
    async () => {
      await Promise.all(pictures)
      // Without it Flare sends the originals and says so only in its debug
      // log.
      expect(
        await container.ask({ process: 'thumbnail-worker', origin }),
        'The process that resizes the pictures is missing'
      )
      return 'pictures are resized outside the server'
    }
  ),

  check('link preview', 'ffmpeg, and Flare itself', async () => {
    const { pageUrl } = await files.h264
    const page = await request(pageUrl, {
      signedIn: false,
      headers: { 'user-agent': 'Mozilla/5.0 (compatible; Discordbot/2.0)' },
    })
    const html = await page.text()
    const [, address] = /property="og:image" content="([^"]+)"/.exec(html) ?? []
    expect(address, `the preview page (${page.status}) names no picture`)
    expect(
      address.includes('/thumbnail'),
      `the preview shows ${address} instead of a frame from the video`
    )
    const picture = await request(address.replaceAll('&amp;', '&'), {
      signedIn: false,
    })
    expect(
      picture.headers.get('content-type') === 'image/webp',
      `the preview's picture answers ${picture.status}`
    )
    return "shows the video's frame to someone who isn't signed in"
  }),

  check(
    'text in pictures',
    'onnxruntime-node, sharp, and bun as a program Flare can fork',
    async () => {
      const { id } = await files.blocks
      const word = Object.keys(WORD).join('')
      const read = await until(async () => {
        const answer = await request(`/api/files/${id}/ocr`)
        const body = await answer.json()
        return answer.status === 202 || answer.status === 503 ? null : body
      }, 1000)
      expect(
        read.success,
        `${read.error} ${await byHand('ocr/detection.onnx', 'ocr/recognition.onnx')}`
      )
      expect(read.text === word, `Flare read "${read.text}", not "${word}"`)
      return `read "${read.text}" with ${Math.round(read.confidence)}% confidence`
    }
  ),

  check(
    'visual search',
    'onnxruntime-node, sharp, ffmpeg and @huggingface/tokenizers',
    async () => {
      const { name } = await files.plain
      await everyFile()
      // The index looks for work every 15 seconds.
      const index = await until(async () => {
        const status = await json('/api/settings/search-index')
        const { files: count, indexed, unreadable } = status.visualSearch
        return status.failures.length || indexed + unreadable >= count
          ? status
          : null
      }, 500)
      const failures = index.failures
        .map((failure) => `${failure.fileName}: ${failure.error}`)
        .join('; ')
      expect(
        !failures,
        `${failures}. ${await byHand('visual/vision_model_quantized.onnx', 'visual/text_model_quantized.onnx')}`
      )
      const { data } = await json('/api/files?search=yellow%20picture')
      const found = data.map((file) => file.name).join(', ')
      expect(
        found === name,
        `"yellow picture" found ${found || 'nothing'} instead of ${name}`
      )
      return `looked at ${index.visualSearch.indexed} pictures and videos, found the yellow one`
    }
  ),

  check(
    'archives',
    'a writable /tmp, archiver, the ZIP reader and tar-stream',
    async () => {
      const picked = [await files.png, await files.svg]
      for (const format of ['zip', 'tar.gz']) {
        const created = await send('POST', '/api/files/archive', {
          fileIds: picked.map(({ id }) => id),
          name: 'picked',
          format,
          folderId: null,
        })
        const archive = created.data.file
        const { data: listing } = await json(`/api/files/${archive.id}/archive`)
        const names = listing.entries.map((entry) => entry.path).join(', ')
        expect(
          names === picked.map((file) => file.name).join(', '),
          `the ${format} lists ${names || 'nothing'}`
        )
        const entry = await request(
          `/api/files/${archive.id}/archive/entry?entry=0`
        )
        expect(
          Buffer.from(await entry.arrayBuffer()).equals(
            await sample(picked[0].name)
          ),
          `${picked[0].name} came out of the ${format} changed`
        )
        const { data: extracted } = await send(
          'POST',
          `/api/files/${archive.id}/archive/extract`,
          { folderId: null, name: `From ${format}` }
        )
        expect(
          extracted.fileCount === picked.length,
          `${extracted.fileCount} of ${picked.length} files came out of the ${format}`
        )
      }
      return 'ZIP and TAR.GZ made, listed, read and extracted'
    }
  ),

  check('data export', 'a writable /tmp and archiver', async () => {
    const all = await everyFile()
    await send('POST', '/api/profile/export/prepared', { replaces: null })
    const ready = await until(async () => {
      const { export: job } = await json('/api/profile/export/prepared')
      expect(job && job.status !== 'failed', 'Flare could not prepare it')
      return job.status === 'ready' ? job : null
    })
    const answer = await request(
      `/api/profile/export/prepared/download?id=${ready.id}`
    )
    const zip = Buffer.from(await answer.arrayBuffer())
    expect(answer.ok, `the download answered ${answer.status}`)
    const inZip = unzip(zip)
    for (const { name } of all) {
      const [, bytes] =
        [...inZip].find(([path]) => path.split('/').pop() === name) ?? []
      expect(
        bytes?.equals(await sample(name)),
        `${name} is ${bytes ? 'changed' : 'missing'} in the export`
      )
    }
    return `${inZip.size} files in ${Math.round(zip.length / 1024)} KB`
  }),

  check('mail', 'nodemailer', async () => {
    const recipient = 'someone@docker.test'
    await send('POST', '/api/settings/email/test', {
      action: 'send',
      recipient,
      config: {
        enabled: true,
        publicUrl: origin,
        fromAddress: 'flare@docker.test',
        smtp: {
          host: '127.0.0.1',
          port: box.mailPort,
          security: 'none',
          authentication: false,
        },
      },
    })
    const letter = await until(() => container.mails[0])
    expect(
      letter.recipients.join().includes(recipient),
      `it went to ${letter.recipients.join() || 'nobody'}`
    )
    const [, subject] = /^Subject: (.*)$/m.exec(letter.text) ?? []
    expect(subject, 'it has no subject')
    return `"${subject.trim()}" arrived over SMTP`
  }),

  hook &&
    check('webhook', 'node:http and node:crypto in bun', async () => {
      const { headers, body } = await until(() => container.webhooks[0])
      const signature = createHmac('sha256', hook.secret)
        .update(`${headers['x-flare-timestamp']}.${body}`)
        .digest('hex')
      expect(
        headers['x-flare-signature'] === `v1=${signature}`,
        "its signature doesn't match its body"
      )
      // Its listener ends with this script.
      await send('POST', '/api/integrations', {
        action: 'delete-webhook',
        id: hook.id,
      })
      return `${JSON.parse(body).type} arrived with a valid signature`
    }),

  check('pages', 'dist/client', async () => {
    const page = await request('/auth/login', { signedIn: false })
    const html = await page.text()
    expect(page.ok, `the sign-in page answered ${page.status}`)
    const assets = new Set(
      [...html.matchAll(/(?:src|href)="(\/[^"]+\.\w+)"/g)].map(
        ([, path]) => path
      )
    )
    expect(assets.size, 'the sign-in page loads no scripts or styles')
    for (const path of assets) {
      const asset = await request(path, { signedIn: false })
      const text = await asset.text()
      expect(asset.ok && text, `${path} answered ${asset.status}`)
      // The image keeps scripts and styles compressed only, and not everything
      // that asks for them takes them that way.
      const plain = await request(path, {
        signedIn: false,
        headers: { 'accept-encoding': 'identity' },
      })
      expect(
        !plain.headers.has('content-encoding') && (await plain.text()) === text,
        `${path} isn't the same without compression`
      )
      if (path.endsWith('.css'))
        for (const [, font] of text.matchAll(/url\((\/[^)]+\.woff2)\)/g))
          assets.add(font)
    }
    return `sign-in page with ${assets.size} scripts, styles and fonts`
  }),
])

// What the maintenance page says about the same parts.
await check(
  'maintenance page',
  'ffmpeg, sharp and a writable uploads folder',
  async () => {
    const { probe } = await send('POST', '/api/settings/maintenance/actions', {
      action: 'probe_storage',
    })
    expect(probe?.ok, `storage can't be written and read: ${probe?.error}`)
    const { systems } = await json('/api/settings/maintenance')
    const summary = (id) =>
      systems.checks.find((item) => item.id === id)?.summary
    for (const id of ['database', 'ffmpeg', 'sharp', 'models'])
      expect(
        systems.checks.find((item) => item.id === id)?.status === 'ok',
        `${id}: ${summary(id)}`
      )
    expect(systems.disk.localDiskTotalBytes > 0, 'the disk has no size')
    const { rssBytes } = systems.runtime
    expect(rssBytes > 0, 'the server has no memory use')
    return `ffmpeg ${summary('ffmpeg')}, storage works, ${Math.round(rssBytes / 1024 ** 2)} MB of memory in use`
  }
)
await finish()

async function finish() {
  await Promise.race([container.leave(), sleep(2000)])
  const seconds = ((performance.now() - started) / 1000).toFixed(1)
  console.log(
    failures.length
      ? `\n${failures.length} failed in ${seconds} s: ${failures.join(', ')}`
      : `\nEverything passed in ${seconds} s`
  )
  process.exit(failures.length ? 1 : 0)
}
