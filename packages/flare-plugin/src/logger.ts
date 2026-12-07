/**
 * Flare's `loggers`, as the package has them: the server writes structured
 * logs with pino, which the package doesn't ship. Here a warning or error
 * goes to stderr, where it can't mix with the results, and the rest is
 * dropped. `build.mjs` puts this in place of `lib/logger`.
 */
type Fields = Record<string, unknown>

const write = (message: string, fields?: Fields) =>
  console.error(
    `flare-plugin: ${message}${fields ? ` ${JSON.stringify(fields)}` : ''}`
  )
const drop = () => {}

const logger = { error: write, warn: write, info: drop, debug: drop }

export const loggers = new Proxy({} as Record<string, typeof logger>, {
  get: () => logger,
})
