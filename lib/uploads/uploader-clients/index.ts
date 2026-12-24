import { z } from 'zod'

import {
  SPECTACLE_CAPTURE_MODES,
  SPECTACLE_RECORDING_MODES,
  type UploaderClientId,
  type UploaderClientMeta,
  type UploaderOptions,
  uploaderClientCatalog,
} from './catalog'

const keysOf = <Modes extends object>(modes: Modes) =>
  Object.keys(modes) as (keyof Modes & string)[]

/**
 * The uploader clients Flare writes ready-to-use files for, with their Zod
 * option schemas attached for server validation. Browser components should
 * import from `./catalog` instead so they don't bundle Zod.
 */
export const uploaderClients: {
  [Id in UploaderClientId]: UploaderClientMeta<UploaderOptions<Id>> & {
    options: z.ZodType<UploaderOptions<Id>>
  }
} = {
  sharex: { ...uploaderClientCatalog.sharex, options: z.object({}) },
  itake: { ...uploaderClientCatalog.itake, options: z.object({}) },
  flameshot: {
    ...uploaderClientCatalog.flameshot,
    options: z.object({
      useWayland: z.boolean(),
      useCompositor: z.boolean(),
    }),
  },
  spectacle: {
    ...uploaderClientCatalog.spectacle,
    options: z.object({
      scriptType: z.enum(['screenshot', 'recording']),
      useWayland: z.boolean(),
      includePointer: z.boolean(),
      captureMode: z.enum(keysOf(SPECTACLE_CAPTURE_MODES)),
      recordingMode: z.enum(keysOf(SPECTACLE_RECORDING_MODES)),
      delay: z.number().min(0).max(10000).optional(),
    }),
  },
  bash: { ...uploaderClientCatalog.bash, options: z.object({}) },
}
