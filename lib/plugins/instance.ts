import pkg from '@/package.json'

import { publicOrigin } from '@/lib/security/public-origin'

/** `ctx.instance`: the Flare a plugin runs on. */
export function instanceInfo() {
  return {
    url: publicOrigin()?.href.replace(/\/$/, '') ?? '',
    version: pkg.version,
  }
}
