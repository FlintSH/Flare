import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/logger', () => ({
  loggers: { visualSearch: { info: vi.fn(), warn: vi.fn(), debug: vi.fn() } },
}))

let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'flare-visual-model-'))
  vi.spyOn(process, 'cwd').mockReturnValue(root)
  vi.resetModules()
})

afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  await rm(root, { recursive: true, force: true })
})

describe('visual search model files', () => {
  it('keeps the model in uploads, where Docker installs keep a volume', async () => {
    const { modelDirectory, VISUAL_MODEL } =
      await import('@/lib/search/visual/model')
    expect(modelDirectory()).toEqual({
      path: join(root, 'uploads', '.models', VISUAL_MODEL.id),
      provided: false,
    })
  })

  it('never keeps a download whose checksum does not match', async () => {
    const fetch = vi.fn(
      async (_url: string) =>
        new Response(new Uint8Array([1, 2, 3]), { status: 200 })
    )
    vi.stubGlobal('fetch', fetch)
    const model = await import('@/lib/search/visual/model')
    await expect(model.ensureModel()).rejects.toThrow(/does not match/)
    // Pinned to a revision, not a moving branch.
    expect(String(fetch.mock.calls[0][0])).toContain(
      `/resolve/${model.VISUAL_MODEL.revision}/`
    )
    const directory = model.modelDirectory().path
    expect(await readdir(directory)).toEqual([])
    expect(await model.modelState()).toMatchObject({ status: 'failed' })
    // The worker waits before trying again.
    expect(model.downloadMayStart()).toBe(false)
  })

  it('uses a provided directory as it is and never downloads into it', async () => {
    const provided = join(root, 'offline-model')
    vi.stubEnv('FLARE_VISUAL_SEARCH_MODEL_DIR', provided)
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    const model = await import('@/lib/search/visual/model')
    await expect(model.ensureModel()).rejects.toThrow(
      /FLARE_VISUAL_SEARCH_MODEL_DIR/
    )
    expect(fetch).not.toHaveBeenCalled()

    const { mkdir } = await import('node:fs/promises')
    await mkdir(provided, { recursive: true })
    for (const file of model.VISUAL_MODEL.files)
      await writeFile(join(provided, file.name), '')
    expect(await model.modelState()).toEqual({ status: 'ready' })
  })
})
