export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    // Next.js binds a response's setHeader as its request starts, so the
    // Content-Length patch has to be in place before the first one.
    await import('./lib/http/content-length')
    const { runStartupTasks } = await import('./lib/startup/index')
    const { loggers } = await import('./lib/logger')
    const logger = loggers.startup

    // Outside the startup tasks, which log a failure and carry on: a config
    // file that can't be applied must stop the server, not leave it running
    // with settings the file didn't intend.
    const { applyConfigFileAtStartup } =
      await import('./lib/config/config-file')
    try {
      await applyConfigFileAtStartup()
    } catch (error) {
      logger.error('The config file could not be applied; stopping', error)
      process.exit(1)
    }

    await runStartupTasks()
    logger.debug('Startup tasks completed via instrumentation hook')
  }
}
