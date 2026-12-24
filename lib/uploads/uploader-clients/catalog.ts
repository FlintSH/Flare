import type { Permission } from '@/lib/permissions/catalog'

/** Every download carries the account upload token. */
export const UPLOADER_DOWNLOAD_PERMISSION: Permission = 'tokens.manage'

/** The share-page link in an upload response: `apiResponse(uploadLinks(…))`. */
export const SHARE_LINK_PATH = 'data.pageUrl'

export const SPECTACLE_CAPTURE_MODES = {
  fullscreen: { label: 'Full desktop', flag: '-f' },
  current: { label: 'Current monitor', flag: '-m' },
  activewindow: { label: 'Active window', flag: '-a' },
  region: { label: 'Select region', flag: '-r' },
}

/**
 * `spectacle -R s` records the screen under the pointer, so recording a whole
 * screen is one choice.
 */
export const SPECTACLE_RECORDING_MODES = {
  current: { label: 'Current monitor recording', flag: 's' },
  region: { label: 'Select region recording', flag: 'r' },
}

export interface UploaderClientMeta<Options extends Record<string, unknown>> {
  label: string
  /** POST clients send their options as a JSON body; GET clients have none. */
  method: 'GET' | 'POST'
  defaults: Options
  /** Commands the generated script checks for before it does anything. */
  dependencies: (options: Options) => string[]
  /** The downloaded file's name, after the account-name prefix. */
  fileName: (options: Options) => string
  contentType: 'application/json' | 'text/plain'
}

/** Screenshot scripts copy the link with the session's clipboard tool. */
const screenshotDependencies = (tool: string, useWayland: boolean) => [
  tool,
  'curl',
  'jq',
  useWayland ? 'wl-copy' : 'xsel',
]

type FlameshotOptions = {
  useWayland: boolean
  /** Hyprland compatibility: Flameshot can't detect Hyprland, so the
   * script reports the desktop as sway. */
  useCompositor: boolean
}

type SpectacleOptions = {
  scriptType: 'screenshot' | 'recording'
  useWayland: boolean
  includePointer: boolean
  captureMode: keyof typeof SPECTACLE_CAPTURE_MODES
  recordingMode: keyof typeof SPECTACLE_RECORDING_MODES
  /** Milliseconds before a screenshot, for API callers; the form has
   * no control for it. */
  delay?: number
}

type UploaderOptionsById = {
  sharex: Record<never, never>
  itake: Record<never, never>
  flameshot: FlameshotOptions
  spectacle: SpectacleOptions
  bash: Record<never, never>
}

export type UploaderClientId = keyof UploaderOptionsById
export type UploaderOptions<Id extends UploaderClientId> =
  UploaderOptionsById[Id]

/**
 * Plain metadata for the uploader clients Flare writes ready-to-use files for,
 * apart from the Zod schemas in `index.ts`, so browser components don't bundle
 * the validator. Typed per client, so a generic `id` keeps its own options.
 */
export const uploaderClientCatalog: {
  [Id in UploaderClientId]: UploaderClientMeta<UploaderOptions<Id>>
} = {
  sharex: {
    label: 'ShareX',
    method: 'GET',
    defaults: {},
    dependencies: () => [],
    fileName: () => 'sharex.sxcu',
    contentType: 'application/json',
  },
  itake: {
    label: 'iTake',
    method: 'GET',
    defaults: {},
    dependencies: () => [],
    fileName: () => 'itake.itup',
    contentType: 'application/json',
  },
  flameshot: {
    label: 'Flameshot',
    method: 'POST',
    defaults: { useWayland: false, useCompositor: false },
    dependencies: ({ useWayland }) =>
      screenshotDependencies('flameshot', useWayland),
    fileName: () => 'flameshot.sh',
    contentType: 'text/plain',
  },
  spectacle: {
    label: 'Spectacle',
    method: 'POST',
    defaults: {
      scriptType: 'screenshot',
      useWayland: false,
      includePointer: false,
      captureMode: 'region',
      recordingMode: 'region',
    },
    dependencies: ({ useWayland }) =>
      screenshotDependencies('spectacle', useWayland),
    fileName: ({ scriptType }) => `spectacle-${scriptType}.sh`,
    contentType: 'text/plain',
  },
  bash: {
    label: 'Bash',
    method: 'GET',
    defaults: {},
    dependencies: () => ['curl', 'jq', 'file'],
    fileName: () => 'upload.sh',
    contentType: 'text/plain',
  },
}

/** In the order the dashboard lists them. */
export const UPLOADER_CLIENT_IDS = Object.keys(
  uploaderClientCatalog
) as UploaderClientId[]

export function uploaderClientRequest<Id extends UploaderClientId>(
  id: Id,
  options: UploaderOptions<Id>,
  profileId?: string
): [string, RequestInit] {
  const url = `/api/profile/${id}${profileId ? `?profileId=${encodeURIComponent(profileId)}` : ''}`
  return uploaderClientCatalog[id].method === 'GET'
    ? [url, {}]
    : [
        url,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(options),
        },
      ]
}
