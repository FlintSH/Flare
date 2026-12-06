/**
 * `FLARE_PLUGINS=off` stops every plugin without touching the database: no
 * check runs and no plugin can be turned on until it's removed. For
 * recovery; the Plugins page says why nothing runs.
 */
export function pluginsOn(
  env: Record<string, string | undefined> = process.env
) {
  return env.FLARE_PLUGINS?.trim().toLowerCase() !== 'off'
}
