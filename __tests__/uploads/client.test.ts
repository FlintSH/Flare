import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
  type ChunkResumeState,
  UploadFailure,
  type UploadResponse,
  choosePartSize,
  isUploadPaused,
  partitionBySize,
  refusedForGood,
  resetUploadTransportHints,
  uploadFile,
  uploadPaste,
  uploadPaused,
} from '@/lib/uploads/client'
import { TYPE_MISMATCH } from '@/lib/uploads/refusals'
import {
  clearAccountResumeSessions,
  fingerprintFile,
  lookupResumeSession,
  rememberResumeSession,
  resumeOptionsDigest,
  sha256Hex,
} from '@/lib/uploads/resume-store'

const MiB = 1024 * 1024
const S3 = 'https://s3.example.test/'
const REQUEST_TOO_LARGE =
  'The upload is larger than the server’s request size limit. Ask your administrator to raise it.'
const uploaded = {
  url: 'https://files.example/alice/note.txt',
  pageUrl: 'https://files.example/alice/note.txt',
  name: 'note.txt',
  size: 5,
  type: 'text/plain',
}

type ProgressListener = (event: {
  total: number
  lengthComputable: boolean
  loaded: number
}) => void

/** Records each request; `server` answers it after the client has sent it. */
class FakeRequest {
  static sent: FakeRequest[] = []
  static inFlight = 0
  static mostInFlight = 0
  static server: (request: FakeRequest) => void = () => {}

  method = ''
  url = ''
  headers: Record<string, string> = {}
  responseHeaders: Record<string, string> = {}
  withCredentials = true
  body: unknown
  status = 0
  statusText = ''
  responseText = ''
  private listeners = new Map<string, (() => void)[]>()
  private progressListeners: ProgressListener[] = []
  upload = {
    addEventListener: (type: string, listener: ProgressListener) => {
      if (type === 'progress') this.progressListeners.push(listener)
    },
  }

  addEventListener(type: string, listener: () => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener])
  }
  open(method: string, url: string) {
    this.method = method
    this.url = url
  }
  setRequestHeader(name: string, value: string) {
    this.headers[name] = value
  }
  getResponseHeader(name: string): string | null {
    const target = name.toLowerCase()
    for (const [key, value] of Object.entries(this.responseHeaders)) {
      if (key.toLowerCase() === target) return value
    }
    return null
  }
  abort() {
    FakeRequest.inFlight = Math.max(0, FakeRequest.inFlight - 1)
    for (const listener of this.listeners.get('abort') ?? []) listener()
  }
  send(body: unknown) {
    this.body = body
    FakeRequest.sent.push(this)
    FakeRequest.inFlight++
    FakeRequest.mostInFlight = Math.max(
      FakeRequest.mostInFlight,
      FakeRequest.inFlight
    )
    queueMicrotask(() => FakeRequest.server(this))
  }

  progress(loaded: number, total = 5) {
    for (const listener of this.progressListeners)
      listener({ lengthComputable: true, loaded, total })
  }
  respond(
    status: number,
    body: unknown,
    statusText = '',
    responseHeaders: Record<string, string> = {}
  ) {
    FakeRequest.inFlight = Math.max(0, FakeRequest.inFlight - 1)
    this.status = status
    this.statusText = statusText
    this.responseHeaders = responseHeaders
    this.responseText = typeof body === 'string' ? body : JSON.stringify(body)
    for (const listener of this.listeners.get('load') ?? []) listener()
  }
  fail() {
    FakeRequest.inFlight = Math.max(0, FakeRequest.inFlight - 1)
    for (const listener of this.listeners.get('error') ?? []) listener()
  }
}

type Answer = (request: FakeRequest) => void

/** Answers the chunked endpoints: the start, each part, then completion. */
function chunkServer(
  answers: {
    init?: Answer
    /** What the start answers about the session, beside its ID. */
    session?: Record<string, unknown>
    part?: (request: FakeRequest, part: number) => void
    /** The part sent straight to S3, once its URL was asked for. */
    s3Part?: Answer
    /** The state of a session found again after a reload. */
    status?: Answer
    complete?: Answer
  } = {}
) {
  const init =
    answers.init ??
    ((request) =>
      request.respond(200, {
        data: { uploadId: 'abc123', fileKey: 'k', ...answers.session },
      }))
  const part =
    answers.part ??
    ((request, number) =>
      request.respond(200, { data: { etag: `"etag-${number}"` } }))
  // The completion route answers without the `data` envelope.
  const complete =
    answers.complete ?? ((request) => request.respond(200, uploaded))
  FakeRequest.server = (request) => {
    if (request.url === '/api/files/chunks') return init(request)
    if (request.url.startsWith(S3)) return answers.s3Part!(request)
    const number = request.url.match(/\/part\/(\d+)$/)?.[1]
    if (number && request.method === 'GET')
      return request.respond(200, { data: { url: `${S3}part-${number}` } })
    if (number) return part(request, Number(number))
    if (request.method === 'GET') return answers.status!(request)
    complete(request)
  }
}
/** The sessions started so far. */
const starts = () =>
  FakeRequest.sent.filter(({ url }) => url === '/api/files/chunks')
const partsSent = (prefix: string) =>
  FakeRequest.sent.filter(
    ({ method, url }) => method === 'PUT' && url.startsWith(prefix)
  )

const fields = (request: FakeRequest) =>
  [...(request.body as FormData).entries()].map(([name, value]) => {
    const entry: unknown = value
    return [name, entry instanceof File ? `file:${entry.name}` : String(entry)]
  })
const sized = (bytes: number) =>
  new File([new Uint8Array(bytes)], 'big.bin', { type: 'application/zip' })
const small = () => new File(['hello'], 'note.txt', { type: 'text/plain' })

beforeEach(() => {
  resetUploadTransportHints()
  FakeRequest.sent = []
  FakeRequest.inFlight = 0
  FakeRequest.mostInFlight = 0
  FakeRequest.server = (request) => request.respond(200, { data: uploaded })
  vi.stubGlobal('XMLHttpRequest', FakeRequest)
})

describe('the size rule', () => {
  it('admits files up to the maximum and returns the rest', () => {
    const fits = sized(10)
    const over = sized(11)
    expect(partitionBySize([fits, over], 10)).toEqual({
      fitting: [fits],
      tooLarge: [over],
    })
  })

  it('admits all files when the limit is null or Infinity', () => {
    const huge = sized(1024)
    expect(partitionBySize([huge], null)).toEqual({
      fitting: [huge],
      tooLarge: [],
    })
    expect(partitionBySize([huge], Infinity)).toEqual({
      fitting: [huge],
      tooLarge: [],
    })
  })

  it('scales part sizes adaptively across file sizes without exceeding 10,000 parts', () => {
    const GiB = 1024 * MiB
    const TiB = 1024 * GiB
    expect(choosePartSize(20 * MiB)).toBe(5 * MiB)
    expect(choosePartSize(500 * MiB)).toBe(8 * MiB)
    expect(choosePartSize(4 * GiB)).toBe(16 * MiB)
    expect(choosePartSize(50 * GiB)).toBe(32 * MiB)
    expect(choosePartSize(250 * GiB)).toBe(64 * MiB)
    const twoTbPart = choosePartSize(2 * TiB, 1024 * MiB)
    expect(Math.ceil((2 * TiB) / twoTbPart)).toBeLessThanOrEqual(10_000)
    const fiveTbPart = choosePartSize(5 * TiB, 1024 * MiB)
    expect(Math.ceil((5 * TiB) / fiveTbPart)).toBeLessThanOrEqual(10_000)
    // Rejects upfront when the file cannot fit in 10,000 parts under the active cap.
    expect(() => choosePartSize(5 * TiB, 64 * MiB)).toThrow(UploadFailure)
  })
})

describe('whole-file uploads', () => {
  it('send options as form fields and the profile and folder as headers', async () => {
    await uploadFile(small(), {
      profileId: 'profile-1',
      folderId: 'folder-1',
      visibility: 'PRIVATE',
      password: 'correct horse',
      expiresAt: new Date('2030-01-01T00:00:00Z'),
      expiryAction: 'SET_PRIVATE',
    })
    const [request] = FakeRequest.sent
    expect(request.method).toBe('POST')
    expect(request.url).toBe('/api/files')
    expect(request.headers).toEqual({
      'X-Upload-Profile': 'profile-1',
      'X-Upload-Folder': 'folder-1',
    })
    expect(fields(request)).toEqual([
      ['file', 'file:note.txt'],
      ['visibility', 'PRIVATE'],
      ['password', 'correct horse'],
      ['expiresAt', '2030-01-01T00:00:00.000Z'],
      ['expiryAction', 'SET_PRIVATE'],
    ])
  })

  it('leave inherited options out and send explicit "none" choices', async () => {
    await uploadFile(small(), {})
    await uploadFile(small(), {
      profileId: null,
      folderId: null,
      expiresAt: null,
    })
    const [inherited, explicit] = FakeRequest.sent
    expect(inherited.headers).toEqual({})
    expect(fields(inherited)).toEqual([['file', 'file:note.txt']])
    // "No folder" is said out loud: saved settings can name one.
    expect(explicit.headers).toEqual({
      'X-Upload-Profile': 'none',
      'X-Upload-Folder': 'none',
    })
    expect(fields(explicit)).toEqual([
      ['file', 'file:note.txt'],
      ['expiresAt', ''],
    ])
  })

  it('clears sent bytes and exposes backoff only between attempts', async () => {
    const events: (number | boolean)[] = []
    FakeRequest.server = (request) => {
      request.progress(549, 549)
      if (FakeRequest.sent.length === 1)
        request.respond(503, { error: 'Unavailable' })
      else request.respond(200, { data: uploaded })
    }
    await uploadFile(sized(186), {}, (bytes) => events.push(bytes), undefined, {
      maxRetries: 1,
      retryBaseMs: 1,
      onBackoff: (waiting) => events.push(waiting),
    })
    expect(events).toEqual([186, 0, true, false, 186, 186])
  })

  it('report progress, then the whole file once the server accepts it', async () => {
    const progress: number[] = []
    FakeRequest.server = (request) => {
      request.progress(200, 500)
      request.progress(500, 500)
      request.respond(200, { data: uploaded })
    }
    await expect(
      uploadFile(small(), {}, (bytes) => progress.push(bytes))
    ).resolves.toEqual(uploaded)
    expect(progress).toEqual([2, 5, 5])
  })

  it('refuse a successful answer that is not an upload', async () => {
    FakeRequest.server = (request) => request.respond(200, '<html>ok</html>')
    await expect(uploadFile(small(), {})).rejects.toThrow(
      'Could not read the upload response.'
    )
  })

  it.each([
    [
      'Flare’s own message',
      413,
      { error: 'The file would exceed your storage quota.' },
      'Payload Too Large',
      'The file would exceed your storage quota.',
    ],
    [
      'the request size limit for a proxy’s 413',
      413,
      '<html><body>413 Request Entity Too Large</body></html>',
      'Request Entity Too Large',
      REQUEST_TOO_LARGE,
    ],
    [
      'the status of other answers without a message',
      502,
      '<html>Bad gateway</html>',
      'Bad Gateway',
      'Couldn’t upload the file. Bad Gateway',
    ],
  ])('report %s', async (_case, status, body, statusText, message) => {
    FakeRequest.server = (request) => request.respond(status, body, statusText)
    await expect(uploadFile(small(), {})).rejects.toThrow(message)
  })

  it('report a lost connection', async () => {
    FakeRequest.server = (request) => request.fail()
    await expect(uploadFile(small(), {})).rejects.toThrow(
      'Network error occurred'
    )
  })
})

describe('chunked uploads', () => {
  it('send files up to 10 MiB in one request', async () => {
    await uploadFile(sized(10 * MiB), {})
    expect(FakeRequest.sent.map((request) => request.url)).toEqual([
      '/api/files',
    ])
  })

  it('start with the options in the JSON body', async () => {
    chunkServer()
    await uploadFile(sized(10 * MiB + 1), {
      profileId: null,
      visibility: 'PUBLIC',
      password: '',
      expiresAt: null,
    })
    const [start] = FakeRequest.sent
    expect(start.method).toBe('POST')
    expect(start.url).toBe('/api/files/chunks')
    expect(start.headers).toEqual({ 'Content-Type': 'application/json' })
    expect(JSON.parse(start.body as string)).toEqual({
      filename: 'big.bin',
      mimeType: 'application/zip',
      size: 10485761,
      profileId: null,
      visibility: 'PUBLIC',
      expiresAt: null,
    })
  })

  it('say "no folder" at the start only when it was chosen', async () => {
    chunkServer()
    await uploadFile(sized(10 * MiB + 1), { folderId: null })
    const [start] = FakeRequest.sent
    expect(JSON.parse(start.body as string)).toMatchObject({ folderId: null })
  })

  it('keeps the file finishing when only the completion reply needs retrying', async () => {
    let attempts = 0
    const onBackoff = vi.fn()
    chunkServer({
      complete(request) {
        if (++attempts === 1) request.respond(503, '', 'Unavailable')
        else request.respond(200, uploaded)
      },
    })
    await expect(
      uploadFile(sized(15 * MiB + 1), {}, undefined, undefined, {
        maxRetries: 1,
        retryBaseMs: 1,
        onBackoff,
      })
    ).resolves.toEqual(uploaded)
    expect(attempts).toBe(2)
    expect(onBackoff).not.toHaveBeenCalled()
  })

  it('send 5 MiB parts in parallel with a sliding window, and complete with parts in order', async () => {
    const waiting: FakeRequest[] = []
    chunkServer({
      part: (request) => {
        waiting.push(request)
        if (waiting.length < 4) return
        for (const pending of waiting.splice(0).reverse()) {
          const number = Number(pending.url.split('/').pop())
          pending.progress(1)
          pending.respond(200, { data: { etag: `"etag-${number}"` } })
        }
      },
    })
    const file = sized(15 * MiB + 1)
    const progress: number[] = []
    await expect(
      uploadFile(file, { folderId: 'folder-1' }, (bytes) =>
        progress.push(bytes)
      )
    ).resolves.toEqual(uploaded)

    const parts = FakeRequest.sent.filter((request) => request.method === 'PUT')
    expect(parts.map((request) => request.url)).toEqual([
      '/api/files/chunks/abc123/part/1',
      '/api/files/chunks/abc123/part/2',
      '/api/files/chunks/abc123/part/3',
      '/api/files/chunks/abc123/part/4',
    ])
    expect(parts.map((request) => (request.body as Blob).size)).toEqual([
      5 * MiB,
      5 * MiB,
      5 * MiB,
      1,
    ])
    expect(FakeRequest.mostInFlight).toBe(4)
    const complete = FakeRequest.sent.at(-1)!
    expect(complete.url).toBe('/api/files/chunks/abc123/complete')
    expect(JSON.parse(complete.body as string)).toEqual({
      parts: [1, 2, 3, 4].map((number) => ({
        ETag: `"etag-${number}"`,
        PartNumber: number,
      })),
    })
    expect(progress.at(-1)).toBe(file.size)
  })

  it('preserves completed parts when paused and resumes without re-uploading them', async () => {
    const fetchSpy = vi.fn().mockResolvedValue(new Response('{}'))
    vi.stubGlobal('fetch', fetchSpy)
    const controller = new AbortController()
    let savedSession: ChunkResumeState | null = null
    const file = sized(15 * MiB + 1)

    chunkServer({
      part: (request, number) => {
        if (number === 1) {
          request.respond(200, { data: { etag: '"etag-1"' } })
          controller.abort(uploadPaused())
        }
      },
    })

    let caught: unknown
    try {
      await uploadFile(file, {}, undefined, controller.signal, {
        partConcurrency: 1,
        onSession: (session) => {
          savedSession = session
        },
      })
    } catch (error) {
      caught = error
    }
    expect(isUploadPaused(caught)).toBe(true)
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(savedSession!.parts.size).toBe(1)

    FakeRequest.sent = []
    chunkServer()

    await expect(
      uploadFile(file, {}, undefined, undefined, {
        resume: savedSession,
        partConcurrency: 2,
      })
    ).resolves.toEqual(uploaded)

    expect(
      FakeRequest.sent.filter((r) => r.url === '/api/files/chunks')
    ).toHaveLength(0)
    expect(
      FakeRequest.sent.filter((r) => r.method === 'PUT').map((r) => r.url)
    ).toEqual([
      '/api/files/chunks/abc123/part/2',
      '/api/files/chunks/abc123/part/3',
      '/api/files/chunks/abc123/part/4',
    ])
  })

  it('pairs backoff notifications for concurrent chunk retries', async () => {
    const attempts = new Set<number>()
    const waiting: boolean[] = []
    chunkServer({
      part: (request, number) => {
        if (number <= 2 && !attempts.has(number)) {
          attempts.add(number)
          request.respond(503, '', 'Unavailable')
        } else request.respond(200, { data: { etag: `"etag-${number}"` } })
      },
    })
    await uploadFile(sized(10 * MiB + 1), {}, undefined, undefined, {
      maxRetries: 1,
      retryBaseMs: 1,
      onBackoff: (value) => waiting.push(value),
    })
    expect(waiting).toEqual([true, true, false, false])
  })

  it('retries transient part errors automatically without restarting the whole file', async () => {
    let part2Attempts = 0
    chunkServer({
      part: (request, number) => {
        if (number === 2 && part2Attempts < 2) {
          part2Attempts++
          request.respond(503, '', 'Service Unavailable')
          return
        }
        request.respond(200, { data: { etag: `"etag-${number}"` } })
      },
    })

    await expect(
      uploadFile(sized(10 * MiB + 1), {}, undefined, undefined, {
        maxRetries: 3,
        retryBaseMs: 1,
      })
    ).resolves.toEqual(uploaded)

    expect(part2Attempts).toBe(2)
    expect(
      FakeRequest.sent.filter((r) => r.url.endsWith('/part/1'))
    ).toHaveLength(1)
    expect(
      FakeRequest.sent.filter((r) => r.url.endsWith('/part/2'))
    ).toHaveLength(3)
  })

  it('uploads directly to S3 via presigned URLs and transparently falls back when CORS blocks it', async () => {
    chunkServer({
      session: {
        storageProvider: 's3',
        maxPartSize: 64 * MiB,
        directMaxPartSize: 512 * MiB,
      },
      s3Part: (request) => {
        expect(request.withCredentials).toBe(false)
        request.respond(200, '', 'OK', { ETag: '"s3-etag"' })
      },
    })
    await expect(uploadFile(sized(10 * MiB + 1), {})).resolves.toEqual(uploaded)
    expect(partsSent(S3)).toHaveLength(3)

    resetUploadTransportHints()
    FakeRequest.sent = []
    chunkServer({
      session: { storageProvider: 's3' },
      s3Part: (request) => request.fail(),
    })
    await expect(
      uploadFile(sized(10 * MiB + 1), {}, undefined, undefined, {
        partConcurrency: 1,
      })
    ).resolves.toEqual(uploaded)
    expect(FakeRequest.sent.filter((r) => r.method === 'GET')).toHaveLength(1)
    expect(partsSent('/api/files/chunks/abc123/part/')).toHaveLength(3)
  })

  it('show the server’s reason when a part is refused', async () => {
    chunkServer({
      part: (request) =>
        request.respond(
          409,
          {
            error:
              'Storage changed during this upload. Please start a new upload.',
          },
          'Conflict'
        ),
    })
    await expect(uploadFile(sized(10 * MiB + 1), {})).rejects.toThrow(
      'Storage changed during this upload. Please start a new upload.'
    )
  })

  it('name the request size limit when a proxy refuses a part', async () => {
    chunkServer({
      part: (request) =>
        request.respond(413, '<html>Too large</html>', 'Payload Too Large'),
    })
    await expect(uploadFile(sized(10 * MiB + 1), {})).rejects.toThrow(
      REQUEST_TOO_LARGE
    )
  })

  it.each([
    [
      'a refused start',
      { init: (request: FakeRequest) => request.respond(500, '', 'Error') },
      'Couldn’t start the upload.',
    ],
    [
      'a start without an upload ID',
      {
        init: (request: FakeRequest) =>
          request.respond(200, { data: { fileKey: 'k' } }),
      },
      'Couldn’t start the upload.',
    ],
    [
      'a part answer without an ETag',
      {
        part: (request: FakeRequest) => request.respond(200, { data: {} }),
      },
      'Couldn’t read the upload response.',
    ],
    [
      'a refused completion',
      { complete: (request: FakeRequest) => request.respond(500, '', 'Error') },
      'Couldn’t finish the upload.',
    ],
    [
      'a completion refused with a reason',
      {
        complete: (request: FakeRequest) =>
          request.respond(400, {
            error: 'Uploaded size does not match the declared file size.',
          }),
      },
      'Uploaded size does not match the declared file size.',
    ],
  ])('report %s', async (_case, answers, message) => {
    chunkServer(answers)
    await expect(uploadFile(sized(10 * MiB + 1), {})).rejects.toThrow(message)
  })

  it('recovers from proxy bare 413 even after a smaller tail part succeeded concurrently', async () => {
    // 105 MiB uses 8 MiB parts (13 x 8 MiB + 1 x 1 MiB tail).
    // Simulate the small tail succeeding before an 8 MiB part returns bare proxy 413.
    const big = new File([new Uint8Array(1)], 'large.bin', {
      type: 'application/octet-stream',
    })
    Object.defineProperty(big, 'size', { value: 105 * MiB })
    big.slice = ((start = 0, end = 105 * MiB) =>
      ({ size: Math.max(0, end - start) }) as Blob) as File['slice']

    chunkServer({
      session: { storageProvider: 'local', maxPartSize: 1024 * MiB },
      part: (request) => {
        const tooLarge = (request.body as Blob).size > 5 * MiB
        if (starts().length === 1 && tooLarge)
          request.respond(413, '<html>413 Request Entity Too Large</html>')
        else request.respond(200, { data: { etag: `"e-${request.url}"` } })
      },
    })

    // Run with concurrency 14 so the 1 MiB tail (part 14) succeeds while 8 MiB parts get 413.
    const result = await uploadFile(
      big,
      { visibility: 'PUBLIC' },
      undefined,
      undefined,
      {
        partConcurrency: 14,
      }
    )
    expect(result).toEqual(uploaded)
    expect(starts()).toHaveLength(2)
  })

  it('restarts with proxy-sized parts when direct S3 upload falls back for >64 MiB parts', async () => {
    // 610 GiB uses 66 MiB parts on direct S3 (1 GiB cap), which exceeds Flare's 64 MiB S3 proxy cap.
    const GiB = 1024 * MiB
    const hugeSize = 610 * GiB
    const huge = new File([new Uint8Array(1)], 'huge.iso', {
      type: 'application/octet-stream',
    })
    Object.defineProperty(huge, 'size', { value: hugeSize })
    huge.slice = ((start = 0, end = hugeSize) =>
      ({ size: Math.max(0, end - start) }) as Blob) as File['slice']

    const abortedIds: string[] = []
    chunkServer({
      init: (request) =>
        request.respond(200, {
          data: {
            uploadId: `s3-${starts().length}`,
            fileKey: 'k',
            storageProvider: 's3',
            maxPartSize: 64 * MiB,
            directMaxPartSize: 1024 * MiB,
          },
        }),
      // CORS refuses the part sent straight to S3.
      s3Part: (request) => request.fail(),
      // Stops here: the restarted session has 9,760 parts.
      part: (request) =>
        request.respond(403, { error: 'Stop test after verifying restart' }),
    })

    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (url) => {
        abortedIds.push(String(url))
        return new Response(JSON.stringify({ data: { cancelled: true } }), {
          status: 200,
        })
      })

    await expect(
      uploadFile(huge, { visibility: 'PUBLIC' }, undefined, undefined, {
        partConcurrency: 1,
      })
    ).rejects.toThrow('Stop test after verifying restart')

    fetchSpy.mockRestore()
    expect(starts()).toHaveLength(2)
    expect(JSON.parse(String(starts()[1].body)).partSize).toBe(64 * MiB)
    expect(abortedIds[0]).toContain('/api/files/chunks/s3-1')
    const proxied = partsSent('/api/files/chunks/')
    expect(proxied.length).toBeGreaterThan(0)
    for (const { body } of proxied)
      expect((body as Blob).size).toBeLessThanOrEqual(64 * MiB)
  })

  function stubResumeStorage() {
    const storage = new Map<string, string>()
    vi.stubGlobal('window', {
      localStorage: {
        getItem: (k: string) => storage.get(k) ?? null,
        setItem: (k: string, v: string) => {
          storage.set(k, v)
        },
        removeItem: (k: string) => {
          storage.delete(k)
        },
      },
    })
  }

  async function savedUpload() {
    stubResumeStorage()
    const accountId = 'alice'
    const options = { visibility: 'PRIVATE' as const }
    const file = sized(10 * MiB + 1)
    const fingerprint = await fingerprintFile(file)
    const optionsDigest = resumeOptionsDigest(options)!
    const saved = {
      fingerprint,
      optionsDigest,
      uploadId: 'original',
      partSize: 5 * MiB,
      expiresAt: Date.now() + 3600_000,
    }
    rememberResumeSession(accountId, saved)
    const lookup = () =>
      lookupResumeSession(accountId, fingerprint, optionsDigest)
    return { accountId, file, options, saved, lookup }
  }

  it('keeps a saved session during a status outage and retries before sending any bytes', async () => {
    const { accountId, file, options, saved, lookup } = await savedUpload()
    chunkServer({
      status: (request) => request.respond(503, { error: 'Database offline' }),
    })
    await expect(
      uploadFile(file, options, undefined, undefined, { accountId })
    ).rejects.toMatchObject({ status: 503 })
    expect(lookup()).toEqual(saved)
    expect(FakeRequest.sent.map(({ method }) => method)).toEqual(['GET'])

    // Retry after a reload. Only the last part had arrived before the outage.
    let attempts = 0
    const sha256 = await sha256Hex(new Uint8Array(1))
    chunkServer({
      status: (request) => {
        if (++attempts === 1) return request.fail()
        request.respond(200, {
          data: {
            size: file.size,
            partSize: saved.partSize,
            completed: false,
            parts: [{ PartNumber: 3, ETag: '"last"', size: 1, sha256 }],
          },
        })
      },
    })
    await expect(
      uploadFile(file, options, undefined, undefined, {
        accountId,
        maxRetries: 1,
        retryBaseMs: 0,
      })
    ).resolves.toEqual(uploaded)
    expect(attempts).toBe(2)
    expect(starts()).toHaveLength(0)
    expect(partsSent('/api/').map(({ url }) => url)).toEqual([
      '/api/files/chunks/original/part/1',
      '/api/files/chunks/original/part/2',
    ])
    expect(JSON.parse(String(FakeRequest.sent.at(-1)!.body))).toEqual({
      parts: [
        { PartNumber: 1, ETag: '"etag-1"' },
        { PartNumber: 2, ETag: '"etag-2"' },
        { PartNumber: 3, ETag: '"last"' },
      ],
    })
    expect(lookup()).toBeNull()
  })

  it('keeps the refreshed session deadline across a second interruption', async () => {
    const { accountId, file, options, saved, lookup } = await savedUpload()
    const expiresAt = saved.expiresAt + 12 * 3600_000
    chunkServer({
      status: (request) =>
        request.respond(200, {
          data: {
            size: file.size,
            partSize: saved.partSize,
            completed: false,
            parts: [],
            expiresAt: new Date(expiresAt).toISOString(),
          },
        }),
      part: (request) => request.respond(503, { error: 'Offline again' }),
    })
    await expect(
      uploadFile(file, options, undefined, undefined, {
        accountId,
        partConcurrency: 1,
      })
    ).rejects.toMatchObject({ status: 503 })
    expect(starts()).toHaveLength(0)
    expect(lookup()).toEqual({ ...saved, expiresAt })
  })

  it('does not replace a newer session saved while checking the old one', async () => {
    const { accountId, file, options, saved, lookup } = await savedUpload()
    const newer = { ...saved, uploadId: 'newer' }
    chunkServer({
      status: (request) => {
        rememberResumeSession(accountId, newer)
        request.respond(200, {
          data: {
            size: file.size,
            partSize: saved.partSize,
            completed: false,
            parts: [],
          },
        })
      },
      part: (request) => request.respond(503, { error: 'Offline again' }),
    })
    await expect(
      uploadFile(file, options, undefined, undefined, {
        accountId,
        partConcurrency: 1,
      })
    ).rejects.toMatchObject({ status: 503 })
    expect(starts()).toHaveLength(0)
    expect(lookup()).toEqual(newer)
  })

  it('restarts an expired paused session even when its first part never arrived', async () => {
    chunkServer({
      part(request, number) {
        if (request.url.includes('/expired/'))
          return request.respond(404, { error: 'Upload not found.' })
        request.respond(200, { data: { etag: `"etag-${number}"` } })
      },
    })
    await expect(
      uploadFile(sized(10 * MiB + 1), {}, undefined, undefined, {
        resume: { uploadId: 'expired', partSize: 5 * MiB, parts: new Map() },
        partConcurrency: 1,
      })
    ).resolves.toEqual(uploaded)
    expect(starts()).toHaveLength(1)
    expect(partsSent('/api/files/chunks/expired/')).toHaveLength(1)
    expect(partsSent('/api/files/chunks/abc123/')).toHaveLength(3)
    expect(FakeRequest.sent.at(-1)!.url).toBe(
      '/api/files/chunks/abc123/complete'
    )
  })

  it('verifies every part hash before reusing a completed cross-reload session', async () => {
    stubResumeStorage()
    const size = 12 * MiB
    const partSize = 5 * MiB
    const bytesA = new Uint8Array(size)
    const bytesB = new Uint8Array(size)
    // Identical head (64 KiB) and tail (64 KiB), differing only in part 2 (middle).
    bytesA[6 * MiB] = 0xaa
    bytesB[6 * MiB] = 0xbb

    const fileA = new File([bytesA], 'disk.img', {
      type: 'application/octet-stream',
      lastModified: 1_700_000_000_000,
    })
    const fileB = new File([bytesB], 'disk.img', {
      type: 'application/octet-stream',
      lastModified: 1_700_000_000_000,
    })

    const partHashesA = await Promise.all([
      sha256Hex(bytesA.subarray(0, 5 * MiB)),
      sha256Hex(bytesA.subarray(5 * MiB, 10 * MiB)),
      sha256Hex(bytesA.subarray(10 * MiB, 12 * MiB)),
    ])
    const fpA = await fingerprintFile(fileA)
    const fpB = await fingerprintFile(fileB)
    expect(fpA).toBe(fpB)

    const options = { visibility: 'PUBLIC' as const }
    const digest = resumeOptionsDigest(options)!
    const completedFileA: UploadResponse = {
      id: 'file-a',
      url: 'https://files.example/alice/disk-a.img',
      pageUrl: 'https://files.example/alice/disk-a.img',
      name: 'disk.img',
      size,
      type: 'application/octet-stream',
    }
    const freshFileB: UploadResponse = {
      id: 'file-b',
      url: 'https://files.example/alice/disk-b.img',
      pageUrl: 'https://files.example/alice/disk-b.img',
      name: 'disk.img',
      size,
      type: 'application/octet-stream',
    }

    let returnEmptyParts = false
    chunkServer({
      session: { storageProvider: 'local', maxPartSize: 1024 * MiB },
      status: (request) =>
        request.respond(200, {
          data: {
            size,
            partSize,
            storageProvider: 'local',
            completed: true,
            parts: returnEmptyParts
              ? []
              : [5, 5, 2].map((mib, index) => ({
                  PartNumber: index + 1,
                  ETag: `"loc-${index + 1}"`,
                  size: mib * MiB,
                  sha256: partHashesA[index],
                })),
            file: completedFileA,
          },
        }),
      complete: (request) => request.respond(200, freshFileB),
    })

    // 1. Exact same fileA verifies all 3 parts and reuses completedFileA without re-uploading.
    rememberResumeSession('acct-1', {
      fingerprint: fpA,
      optionsDigest: digest,
      uploadId: 'up-a',
      partSize,
      expiresAt: Date.now() + 3600_000,
    })
    const resA = await uploadFile(fileA, options, undefined, undefined, {
      accountId: 'acct-1',
    })
    expect(resA).toEqual(completedFileA)
    expect(starts()).toHaveLength(0)

    // The same on plain HTTP, where browsers have no SubtleCrypto.
    rememberResumeSession('acct-1', {
      fingerprint: fpA,
      optionsDigest: digest,
      uploadId: 'up-a',
      partSize,
      expiresAt: Date.now() + 3600_000,
    })
    const secure = crypto
    vi.stubGlobal('crypto', {})
    expect(
      await uploadFile(fileA, options, undefined, undefined, {
        accountId: 'acct-1',
      })
    ).toEqual(completedFileA)
    expect(starts()).toHaveLength(0)
    vi.stubGlobal('crypto', secure)

    // 2. Different fileB (same head/tail/mtime, different middle) fails part 2 hash check and uploads fresh.
    rememberResumeSession('acct-1', {
      fingerprint: fpA,
      optionsDigest: digest,
      uploadId: 'up-a',
      partSize,
      expiresAt: Date.now() + 3600_000,
    })
    const resB = await uploadFile(fileB, options, undefined, undefined, {
      accountId: 'acct-1',
    })
    expect(resB).toEqual(freshFileB)
    expect(starts()).toHaveLength(1)

    // 3. Completed session with no recorded part hashes fails closed and uploads fresh.
    returnEmptyParts = true
    rememberResumeSession('acct-1', {
      fingerprint: fpA,
      optionsDigest: digest,
      uploadId: 'up-a',
      partSize,
      expiresAt: Date.now() + 3600_000,
    })
    const resUnverified = await uploadFile(
      fileA,
      options,
      undefined,
      undefined,
      {
        accountId: 'acct-1',
      }
    )
    expect(resUnverified).toEqual(freshFileB)
    expect(starts()).toHaveLength(2)

    clearAccountResumeSessions('acct-1')
  })
})

describe('a whole file a proxy refuses', () => {
  it('goes up in parts, whose retries don’t send the whole file again', async () => {
    let whole = 0
    let parts = 0
    FakeRequest.server = (request) => {
      if (request.url === '/api/files') {
        whole += 1
        request.respond(413, '<html>Too large</html>', 'Payload Too Large')
      } else if (request.url === '/api/files/chunks') {
        request.respond(200, { data: { uploadId: 'abc123', fileKey: 'k' } })
      } else {
        parts += 1
        request.respond(503, '', 'Service Unavailable')
      }
    }
    await expect(
      uploadFile(sized(6 * MiB), {}, undefined, undefined, {
        maxRetries: 2,
        retryBaseMs: 0,
        partConcurrency: 1,
      })
    ).rejects.toMatchObject({ status: 503 })
    expect(whole).toBe(1)
    expect(parts).toBe(3)
  })
})

describe('pastes', () => {
  const paste = () => new File(['hi'], 'paste.txt', { type: 'text/plain' })

  it('are marked as pastes and send the upload fields', async () => {
    await expect(
      uploadPaste(paste(), {
        profileId: null,
        visibility: 'PRIVATE',
        password: 'correct horse',
      })
    ).resolves.toEqual(uploaded)
    const [request] = FakeRequest.sent
    expect(request.url).toBe('/api/files')
    expect(request.headers).toEqual({
      'X-Flare-Paste': 'true',
      'X-Upload-Profile': 'none',
    })
    expect(fields(request)).toEqual([
      ['file', 'file:paste.txt'],
      ['visibility', 'PRIVATE'],
      ['password', 'correct horse'],
    ])
  })

  it.each([
    [500, '<html>oops</html>', 'Couldn’t create the paste. Try again.'],
    [
      403,
      { error: 'You do not have permission to create pastes.' },
      'You do not have permission to create pastes.',
    ],
    [413, '<html>Too large</html>', REQUEST_TOO_LARGE],
    [
      200,
      { data: { name: 'paste.txt' } },
      'Could not read the upload response.',
    ],
  ])('report a %i answer', async (status, body, message) => {
    FakeRequest.server = (request) => request.respond(status, body)
    await expect(uploadPaste(paste(), {})).rejects.toThrow(message)
  })
})

describe('refusals that a retry cannot fix', () => {
  it('counts a refused type or size, not quota, sign-in or server trouble', () => {
    expect(
      refusedForGood(
        new UploadFailure(
          `${TYPE_MISMATCH}: detected image/png, claimed text/plain`,
          400
        )
      )
    ).toBe(true)
    expect(
      refusedForGood(
        new UploadFailure('A file exceeds the upload size limit.', 413)
      )
    ).toBe(true)
    expect(refusedForGood(new UploadFailure(REQUEST_TOO_LARGE, 413))).toBe(
      false
    )
    // A proxy that answers in JSON of its own.
    expect(
      refusedForGood(new UploadFailure('Request entity too large', 413))
    ).toBe(false)
    expect(refusedForGood(new UploadFailure('Invalid filename.', 400))).toBe(
      false
    )
    expect(refusedForGood(new UploadFailure('Use multipart.', 415))).toBe(false)
    expect(
      refusedForGood(
        new UploadFailure('This would exceed your storage quota.', 413)
      )
    ).toBe(false)
    expect(refusedForGood(new UploadFailure('Conflict', 409))).toBe(false)
    expect(refusedForGood(new UploadFailure('Down', 503))).toBe(false)
    expect(refusedForGood(new Error('Network error'))).toBe(false)
  })
})
