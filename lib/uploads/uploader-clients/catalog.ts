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
  /** The tool's name: its chip, and what a new connection is called. */
  label: string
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
    defaults: {},
    dependencies: () => [],
    fileName: () => 'sharex.sxcu',
    contentType: 'application/json',
  },
  itake: {
    label: 'iTake',
    defaults: {},
    dependencies: () => [],
    fileName: () => 'itake.itup',
    contentType: 'application/json',
  },
  flameshot: {
    label: 'Flameshot',
    defaults: { useWayland: false, useCompositor: false },
    dependencies: ({ useWayland }) =>
      screenshotDependencies('flameshot', useWayland),
    fileName: () => 'flameshot.sh',
    contentType: 'text/plain',
  },
  spectacle: {
    label: 'Spectacle',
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
    label: 'Bash script',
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
