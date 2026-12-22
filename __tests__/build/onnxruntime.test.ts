import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import {
  PINNED,
  installedVersion,
  replaceLibrary,
} from '../../docker/onnxruntime'

let work = ''
let archive = Buffer.alloc(0)
let pinned = PINNED

/** An installed package whose library is also in Bun's cache. */
function install(version = '9.9.9') {
  const dir = mkdtempSync(path.join(work, 'package-'))
  const bin = path.join(dir, 'bin/napi-v6/linux/x64')
  mkdirSync(bin, { recursive: true })
  writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ version }))
  const cached = path.join(dir, 'cached')
  writeFileSync(cached, 'from npm')
  const library = path.join(bin, 'libonnxruntime.so.1')
  linkSync(cached, library)
  const read = (file: string) => readFileSync(file, 'utf8')
  return {
    dir,
    files: () => readdirSync(bin),
    library: () => read(library),
    cached: () => read(cached),
  }
}

beforeAll(() => {
  work = mkdtempSync(path.join(tmpdir(), 'flare-onnxruntime-'))
  const release = 'onnxruntime-linux-x64-9.9.9'
  mkdirSync(path.join(work, release, 'lib'), { recursive: true })
  writeFileSync(
    path.join(work, release, 'lib/libonnxruntime.so.9.9.9'),
    'cpu only'
  )
  const tar = spawnSync('tar', ['-czf', '-', '-C', work, release])
  archive = tar.stdout
  pinned = {
    version: '9.9.9',
    sha256: {
      x64: createHash('sha256').update(archive).digest('hex'),
      arm64: '',
    },
  }
})

afterAll(() => {
  if (work) rmSync(work, { recursive: true, force: true })
})

describe('the onnxruntime library in the Docker image', () => {
  it('is pinned for the onnxruntime-node version Flare installs', () => {
    expect(
      PINNED.version,
      'Run `bun docker/onnxruntime.ts pin` and put what it prints in docker/onnxruntime.ts'
    ).toBe(
      installedVersion(
        path.resolve(__dirname, '../../node_modules/onnxruntime-node')
      )
    )
    for (const hash of Object.values(PINNED.sha256))
      expect(hash).toMatch(/^[0-9a-f]{64}$/)
  })

  it("replaces npm's library and leaves the copy in Bun's cache alone", async () => {
    const npm = install()
    const download = vi.fn(async () => archive)
    await replaceLibrary(npm.dir, 'x64', pinned, download)
    expect(download).toHaveBeenCalledWith('9.9.9', 'x64')
    expect(npm.library()).toBe('cpu only')
    expect(npm.cached()).toBe('from npm')
    expect(npm.files()).toEqual(['libonnxruntime.so.1'])
  })

  it('stops before downloading when another version is installed', async () => {
    const npm = install('10.0.0')
    const download = vi.fn(async () => archive)
    await expect(
      replaceLibrary(npm.dir, 'x64', pinned, download)
    ).rejects.toThrow(
      /onnxruntime-node 10\.0\.0 is installed.*pins the library of 9\.9\.9.*docker\/onnxruntime\.ts pin/
    )
    expect(download).not.toHaveBeenCalled()
    expect(npm.library()).toBe('from npm')
  })

  it("keeps npm's library when the archive isn't the pinned one", async () => {
    const npm = install()
    await expect(
      replaceLibrary(npm.dir, 'x64', pinned, async () => Buffer.from('other'))
    ).rejects.toThrow(/has SHA-256 .* not the pinned/)
    expect(npm.library()).toBe('from npm')
  })
})
