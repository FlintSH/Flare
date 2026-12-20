// The screenshot tools' own switches, as a connection's forms hold them.
import {
  type UploaderClientId,
  type UploaderOptions,
  uploaderClientCatalog,
} from '@/lib/uploads/uploader-clients/catalog'

/** The switches of the tools that have any. */
export type ToolSwitches = {
  flameshot: UploaderOptions<'flameshot'>
  spectacle: UploaderOptions<'spectacle'>
}

/** Every tool's switches as the tool ships them. */
export const DEFAULT_TOOL_SWITCHES: ToolSwitches = {
  flameshot: uploaderClientCatalog.flameshot.defaults,
  spectacle: uploaderClientCatalog.spectacle.defaults,
}

/** Whether a tool has switches of its own to set before its file is made. */
export const hasSwitches = (
  tool: UploaderClientId
): tool is keyof ToolSwitches => tool === 'flameshot' || tool === 'spectacle'

/** The switches a file for `tool` is made with: its own, or none. */
export function switchesFor(
  tool: UploaderClientId,
  switches: ToolSwitches
): Record<string, unknown> | undefined {
  return hasSwitches(tool) ? switches[tool] : undefined
}
