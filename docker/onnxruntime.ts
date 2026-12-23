// Puts onnxruntime's CPU-only library into the Docker image.
//
// Text recognition and visual search run on the CPU. The linux/x64 library in
// onnxruntime-node also holds the WebGPU backend, 18 MB that Flare never uses,
// and npm has no package without it. The same version's release on GitHub is
// built from the same commit without WebGPU, so its library takes the place of
// npm's. On arm64 npm's has no WebGPU yet, and the two hold the same code.
//
//   bun docker/onnxruntime.ts       replace the library in node_modules
//   bun docker/onnxruntime.ts pin   print what to pin after an update
//
// docker/native-packages.ts runs next and checks that the new one works.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { setTimeout } from 'node:timers/promises'

type Architecture = 'x64' | 'arm64'

/**
 * The version Flare installs, and the SHA-256 of its release archive for each
 * architecture. `bun docker/onnxruntime.ts pin` prints this after an update.
 */
export const PINNED = {
  version: '1.31.1',
  sha256: {
    x64: 'c849e36a1ef3e22d4ff217b9d1ce4a3cf5b9467b975610913ae959ad5b16bdc9',
    arm64: '5317505e2da99be65f8e2775ba3c2afd6d2961fd78aba1bd8f56159f48820c78',
  },
}

const TRIES = 3

/** What the releases call each architecture. */
const RELEASE_NAMES = { x64: 'x64', arm64: 'aarch64' }

function releaseFolder(version: string, arch: Architecture) {
  return `onnxruntime-linux-${RELEASE_NAMES[arch]}-${version}`
}

function sha256(bytes: Buffer) {
  return createHash('sha256').update(bytes).digest('hex')
}

export function installedVersion(packageDir: string): string {
  const manifest: { version: string } = JSON.parse(
    readFileSync(join(packageDir, 'package.json'), 'utf8')
  )
  return manifest.version
}

/** The library npm installed. Its folder names the Node-API version. */
function libraryPath(packageDir: string, arch: Architecture) {
  const bin = join(packageDir, 'bin')
  const found = readdirSync(bin)
    .map((api) => join(bin, api, 'linux', arch, 'libonnxruntime.so.1'))
    .filter((path) => existsSync(path))
  if (found.length !== 1)
    throw new Error(
      `Expected one linux/${arch} libonnxruntime.so.1 under ${bin}, found ${found.length}`
    )
  return found[0]
}

async function downloadRelease(
  version: string,
  arch: Architecture
): Promise<Buffer> {
  const url = `https://github.com/microsoft/onnxruntime/releases/download/v${version}/${releaseFolder(version, arch)}.tgz`
  let failure = ''
  for (let attempt = 0; attempt < TRIES; attempt++) {
    if (attempt) await setTimeout(attempt * 2000)
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(60_000) })
      if (response.ok) return Buffer.from(await response.arrayBuffer())
      failure = `the server answered ${response.status}`
      // Asking again won't make a release that isn't there.
      if (response.status === 404) break
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error)
    }
  }
  throw new Error(`Could not download ${url}: ${failure}`)
}

function libraryFrom(archive: Buffer, version: string, arch: Architecture) {
  const file = `${releaseFolder(version, arch)}/lib/libonnxruntime.so.${version}`
  const { status, stdout, stderr } = spawnSync('tar', ['-xzOf', '-', file], {
    input: archive,
    maxBuffer: Infinity,
  })
  if (status !== 0 || !stdout.length)
    throw new Error(`Could not take ${file} from the release: ${stderr}`)
  return stdout
}

/**
 * Replaces the library of the installed package with the pinned release's.
 * Stops when another version is installed: the two only load together.
 */
export async function replaceLibrary(
  packageDir: string,
  arch: Architecture,
  pinned = PINNED,
  download = downloadRelease
) {
  const version = installedVersion(packageDir)
  if (version !== pinned.version)
    throw new Error(
      `onnxruntime-node ${version} is installed, but docker/onnxruntime.ts pins the library of ${pinned.version}. ` +
        'Run `bun docker/onnxruntime.ts pin` and put what it prints in that file.'
    )
  const path = libraryPath(packageDir, arch)
  const archive = await download(version, arch)
  const hash = sha256(archive)
  if (hash !== pinned.sha256[arch])
    throw new Error(
      `The onnxruntime ${version} release for ${arch} has SHA-256 ${hash}, not the pinned ${pinned.sha256[arch]}`
    )
  const library = libraryFrom(archive, version, arch)
  const before = statSync(path).size
  // Bun links installed files to its cache, so writing into this one would
  // change the cached package too. A new file takes its name instead.
  writeFileSync(`${path}.new`, library)
  renameSync(`${path}.new`, path)
  return { version, before, after: library.length }
}

async function printPins(packageDir: string) {
  const version = installedVersion(packageDir)
  const lines = []
  for (const arch of ['x64', 'arm64'] as const) {
    const archive = await downloadRelease(version, arch)
    // Fails here, not in the next image build, if the archive has changed.
    libraryFrom(archive, version, arch)
    lines.push(`    ${arch}: '${sha256(archive)}',`)
  }
  console.log(
    [`  version: '${version}',`, '  sha256: {', ...lines, '  },'].join('\n')
  )
}

if (import.meta.main) {
  const packageDir = join(process.cwd(), 'node_modules/onnxruntime-node')
  try {
    if (process.argv[2] === 'pin') await printPins(packageDir)
    else {
      const arch = process.arch as Architecture
      const { version, before, after } = await replaceLibrary(packageDir, arch)
      const mb = (bytes: number) => `${(bytes / 1e6).toFixed(1)} MB`
      console.log(
        `onnxruntime ${version} for ${arch}: ${mb(before)} from npm, ${mb(after)} for the CPU only`
      )
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : error)
    process.exit(1)
  }
}
