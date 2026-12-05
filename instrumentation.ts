export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    // Next.js binds a response's setHeader as its request starts, so the
    // Content-Length patch has to be in place before the first one.
    await import('./lib/http/content-length')
    const { runStartupTasks } = await import('./lib/startup/index')
    const { loggers } = await import('./lib/logger')
    const logger = loggers.startup

    await runStartupTasks()
    logger.debug('Startup tasks completed via instrumentation hook')
  }
}
