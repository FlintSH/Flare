// The build's TypeScript check, which `bun run build` runs first. With
// FLARE_SKIP_BUILD_TYPECHECK=1 it is skipped: Flare's CI sets that for image
// builds whose types its Code Quality job already checks. Anywhere else, a
// type error stops the build.
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'

if (process.env.FLARE_SKIP_BUILD_TYPECHECK === '1') {
  console.log('Skipping the type check (FLARE_SKIP_BUILD_TYPECHECK=1)')
} else {
  console.log('Checking types')
  // The same check as `bun --bun x tsc --noEmit`, for the project in the
  // working directory, with the compiler Flare installs.
  const tsc = createRequire(import.meta.url).resolve('typescript/bin/tsc')
  const check = spawnSync(process.execPath, [tsc, '--noEmit'], {
    stdio: 'inherit',
  })
  if (check.status !== 0) process.exit(check.status ?? 1)
}
