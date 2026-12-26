// What the image runs, as PID 1. A start with nothing to migrate only asks the
// database whether that is so. Any other start runs prepare.ts first, in a
// process of its own, which waits for PostgreSQL and says what is wrong.

const STOP_STATUS = { SIGTERM: 143, SIGINT: 130 } as const

let prepare: Bun.Subprocess | undefined
let stopStatus: number | undefined
let serving = false
// PID 1 never sees a signal it has no handler for, so these come before
// anything that takes time to load.
for (const signal of ['SIGTERM', 'SIGINT'] as const)
  process.on(signal, () => {
    // The server has its own way to stop.
    if (serving) return
    stopStatus = STOP_STATUS[signal]
    // It gives up waiting for the database, or finishes the migration it is
    // in and applies no other.
    if (prepare) prepare.kill(signal)
    else process.exit(stopStatus)
  })

const { isPrepared } = await import('@/lib/startup/prepared')
if (await isPrepared()) {
  console.log('Database is up to date.')
} else {
  // prepare.ts from source, prepare.mjs in a build. This file's own name doesn't
  // tell: compiled into a program, it ends in .js.
  const script = Bun.resolveSync('./prepare', import.meta.dirname)
  prepare = Bun.spawn([process.execPath, script], {
    stdio: ['ignore', 'inherit', 'inherit'],
  })
  const status = await prepare.exited
  if (stopStatus ?? status) process.exit(stopStatus ?? status)
  prepare = undefined
}

await import('./index')
serving = true
