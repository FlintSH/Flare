import { z } from 'zod'

import {
  SHARE_LINK_PATH,
  SPECTACLE_CAPTURE_MODES,
  SPECTACLE_CAPTURE_MODE_VALUES,
  SPECTACLE_RECORDING_MODES,
  SPECTACLE_RECORDING_MODE_VALUES,
  UPLOADER_CLIENT_IDS,
  UPLOADER_DOWNLOAD_PERMISSION,
  type UploaderClientId,
  type UploaderClientMeta,
  type UploaderOptions,
  uploaderClientCatalog,
  uploaderClientRequest,
} from './catalog'

export {
  SHARE_LINK_PATH,
  SPECTACLE_CAPTURE_MODES,
  SPECTACLE_RECORDING_MODES,
  UPLOADER_CLIENT_IDS,
  UPLOADER_DOWNLOAD_PERMISSION,
  type UploaderClientId,
  type UploaderOptions,
  uploaderClientRequest,
}

interface UploaderClient<
  Options extends Record<string, unknown>,
> extends UploaderClientMeta<Options> {
  options: z.ZodType<Options>
}

const uploaderClient = <Id extends UploaderClientId>(
  id: Id,
  options: z.ZodType<UploaderOptions<Id>>
): UploaderClient<UploaderOptions<Id>> => ({
  ...uploaderClientCatalog[id],
  options,
})

const captureMode = z.enum(SPECTACLE_CAPTURE_MODE_VALUES)
const recordingMode = z.enum(SPECTACLE_RECORDING_MODE_VALUES)

/**
 * The uploader clients Flare writes ready-to-use files for, with their Zod
 * option schemas attached for server validation. Browser components should
 * import from `./catalog` instead so they don't bundle Zod.
 */
const clients = {
  sharex: uploaderClient('sharex', z.object({})),
  itake: uploaderClient('itake', z.object({})),
  flameshot: uploaderClient(
    'flameshot',
    z.object({
      useWayland: z.boolean(),
      useCompositor: z.boolean(),
    })
  ),
  spectacle: uploaderClient(
    'spectacle',
    z.object({
      scriptType: z.enum(['screenshot', 'recording']),
      useWayland: z.boolean(),
      includePointer: z.boolean(),
      captureMode,
      recordingMode,
      delay: z.number().min(0).max(10000).optional(),
    })
  ),
  bash: uploaderClient('bash', z.object({})),
}

/** Typed per client, so a generic `id` keeps its own option types. */
export const uploaderClients: {
  [Id in UploaderClientId]: UploaderClient<UploaderOptions<Id>>
} = clients
