/**
 * What `import { definePlugin } from 'flare-plugin'` gives outside Flare, so
 * other tools can load a plugin file. Inside Flare, and under
 * `flare-plugin test`, the sandbox supplies these instead, the same way.
 */

/** Declares a plugin. Export what it returns as the default export. */
export function definePlugin(plugin) {
  return plugin
}

/** Throw to end a run as failed, with this message. It isn't retried. */
export class Fail extends Error {
  constructor(message) {
    super(message)
    this.name = 'Fail'
  }
}

/** What `fetch` throws for a status outside 200 to 299. */
export class FetchError extends Error {
  constructor(status, host) {
    super(`Request to ${host} failed with status ${status}`)
    this.name = 'FetchError'
    this.status = status
  }
}
