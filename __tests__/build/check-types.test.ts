import pkg from '@/package.json'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const script = path.resolve(__dirname, '../../scripts/check-types.ts')
let project = ''

/** Runs the build's type check on a small project holding one type error. */
function check(skip: string | undefined) {
  const env = { ...process.env }
  delete env.FLARE_SKIP_BUILD_TYPECHECK
  if (skip !== undefined) env.FLARE_SKIP_BUILD_TYPECHECK = skip
  const result = spawnSync('bun', [script], {
    cwd: project,
    env,
    encoding: 'utf8',
  })
  return { status: result.status, output: result.stdout + result.stderr }
}

beforeAll(() => {
  project = mkdtempSync(path.join(tmpdir(), 'flare-check-types-'))
  writeFileSync(
    path.join(project, 'tsconfig.json'),
    JSON.stringify({
      compilerOptions: { strict: true, noEmit: true, types: [] },
      include: ['*.ts'],
    })
  )
  writeFileSync(
    path.join(project, 'broken.ts'),
    "export const port: number = 'three thousand'\n"
  )
})

afterAll(() => {
  if (project) rmSync(project, { recursive: true, force: true })
})

describe('the build type check', () => {
  it('runs before the build', () => {
    expect(pkg.scripts.build).toMatch(/^bun scripts\/check-types\.ts && /)
  })

  it.each([undefined, '', '0', 'true'])(
    'stops the build on a type error unless the switch is exactly 1: %s',
    (skip) => {
      const { status, output } = check(skip)
      expect(status).not.toBe(0)
      expect(output).toContain('Checking types')
      expect(output).toContain('broken.ts(1,14): error TS2322')
    },
    30_000
  )

  it('is skipped with FLARE_SKIP_BUILD_TYPECHECK=1', () => {
    const { status, output } = check('1')
    expect(status).toBe(0)
    expect(output).toContain(
      'Skipping the type check (FLARE_SKIP_BUILD_TYPECHECK=1)'
    )
    expect(output).not.toContain('TS2322')
  })
})
