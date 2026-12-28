import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const repoRoot = path.resolve(__dirname, '../..')
const repoPackage = JSON.parse(
  readFileSync(path.join(repoRoot, 'package.json'), 'utf8')
) as { scripts: { build: string } }
const viteConfigImport = path.join(repoRoot, 'vite.config.ts')

const tempDirs: string[] = []

function makeFixture(options: {
  source: string
  parallel: boolean
  withBuildInfo: boolean
}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'flare-build-typecheck-'))
  tempDirs.push(dir)

  symlinkSync(
    path.join(repoRoot, 'node_modules'),
    path.join(dir, 'node_modules')
  )
  mkdirSync(path.join(dir, 'src'), { recursive: true })
  mkdirSync(path.join(dir, 'scripts'), { recursive: true })
  mkdirSync(path.join(dir, 'dist/client'), { recursive: true })

  writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify(
      {
        name: 'flare-build-typecheck-fixture',
        private: true,
        type: 'module',
        scripts: {
          build: repoPackage.scripts.build,
        },
      },
      null,
      2
    )
  )
  writeFileSync(
    path.join(dir, 'tsconfig.json'),
    JSON.stringify(
      {
        compilerOptions: {
          target: 'ES2022',
          module: 'ESNext',
          moduleResolution: 'bundler',
          strict: true,
          skipLibCheck: true,
          types: [],
          noEmit: true,
          incremental: true,
        },
        include: ['src/**/*.ts'],
      },
      null,
      2
    )
  )
  writeFileSync(
    path.join(dir, 'index.html'),
    '<!doctype html><script type="module" src="/src/main.ts"></script>\n'
  )
  writeFileSync(path.join(dir, 'src/main.ts'), options.source)
  writeFileSync(path.join(dir, 'dist/client/previous.txt'), 'previous-client\n')
  writeFileSync(
    path.join(dir, 'scripts/build-server.ts'),
    "import { writeFileSync } from 'node:fs'\nwriteFileSync('server-ran.txt', 'ran')\n"
  )

  if (options.withBuildInfo) {
    // Seed a valid incremental buildinfo file so checkTypes() enters its parallel branch.
    writeFileSync(
      path.join(dir, 'src/main.ts'),
      'export const ok: number = 1\n'
    )
    const seed = spawnSync('bun', ['--bun', 'x', 'tsc', '--noEmit'], {
      cwd: dir,
      encoding: 'utf8',
    })
    expect(seed.status, seed.stderr).toBe(0)
    expect(existsSync(path.join(dir, 'tsconfig.tsbuildinfo'))).toBe(true)
    writeFileSync(path.join(dir, 'src/main.ts'), options.source)
  }

  const cores = options.parallel ? 4 : 1
  const memory = options.parallel ? 16 : 4
  writeFileSync(
    path.join(dir, 'vite.config.ts'),
    `import { writeFileSync } from 'node:fs'
import { defineConfig } from 'vite'
import { checkTypes } from ${JSON.stringify(viteConfigImport)}

export default defineConfig({
  plugins: [
    checkTypes({ root: import.meta.dirname, cores: ${cores}, memory: ${memory} }),
    {
      name: 'probe-transform',
      transform(_code, id) {
        if (id.endsWith('/src/main.ts')) {
          writeFileSync('transformed.txt', 'yes')
        }
      },
    },
  ],
  build: {
    outDir: 'dist/client',
    emptyOutDir: true,
    copyPublicDir: false,
  },
})
`
  )

  return dir
}

function runPackageBuild(dir: string) {
  const env = { ...process.env }
  delete env.FLARE_SKIP_BUILD_TYPECHECK
  return spawnSync('bun', ['run', 'build'], {
    cwd: dir,
    env,
    encoding: 'utf8',
  })
}

describe('package build type check', { timeout: 60_000 }, () => {
  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()
      if (dir) rmSync(dir, { recursive: true, force: true })
    }
  })

  it('fails in buildStart without buildinfo, preserving dist/client and skipping the server build', () => {
    const dir = makeFixture({
      source: "export const broken: number = 'wrong'\n",
      parallel: false,
      withBuildInfo: false,
    })

    const result = runPackageBuild(dir)
    const output = `${result.stdout}\n${result.stderr}`

    expect(result.status).not.toBe(0)
    expect(output).toContain('TS2322')
    expect(output).toContain('Type checking failed')
    expect(existsSync(path.join(dir, 'transformed.txt'))).toBe(false)
    expect(
      readFileSync(path.join(dir, 'dist/client/previous.txt'), 'utf8')
    ).toBe('previous-client\n')
    expect(existsSync(path.join(dir, 'server-ran.txt'))).toBe(false)
  })

  it('fails in buildEnd when running in parallel, preserving dist/client and skipping the server build', () => {
    const dir = makeFixture({
      source: "export const broken: number = 'wrong'\n",
      parallel: true,
      withBuildInfo: true,
    })

    const result = runPackageBuild(dir)
    const output = `${result.stdout}\n${result.stderr}`

    expect(result.status).not.toBe(0)
    expect(output).toContain('TS2322')
    expect(output).toContain('Type checking failed')
    expect(existsSync(path.join(dir, 'transformed.txt'))).toBe(true)
    expect(
      readFileSync(path.join(dir, 'dist/client/previous.txt'), 'utf8')
    ).toBe('previous-client\n')
    expect(existsSync(path.join(dir, 'server-ran.txt'))).toBe(false)
  })

  it('replaces dist/client and runs the server build once types pass', () => {
    const dir = makeFixture({
      source: 'export const ok: number = 42\n',
      parallel: true,
      withBuildInfo: true,
    })

    const result = runPackageBuild(dir)
    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0)
    expect(existsSync(path.join(dir, 'dist/client/previous.txt'))).toBe(false)
    expect(existsSync(path.join(dir, 'server-ran.txt'))).toBe(true)
  })
})
