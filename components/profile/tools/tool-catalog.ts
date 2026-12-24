// What the Connections list says about each screenshot tool: its name, where
// it runs, and the words around its download.
import type { UploaderClientId } from '@/lib/uploads/uploader-clients/catalog'

import type { ToolSwitches } from './tool-switches'

type ToolCopy = {
  /** The tool's name: its chip, and what a new connection is called. */
  name: string
  /** Where it runs and what its file does. */
  about: string
  /** The button that makes the file and saves it. */
  download: (switches: ToolSwitches) => string
  /** The toast once the file is saved: that it was, and what to do with it. */
  downloaded: { title: string; description: string }
}

export const TOOL_COPY: Record<UploaderClientId, ToolCopy> = {
  sharex: {
    name: 'ShareX',
    about: 'On Windows, open the .sxcu file in ShareX.',
    download: () => 'Download config',
    downloaded: {
      title: 'ShareX config downloaded',
      description: 'Open the .sxcu file in ShareX and confirm the import.',
    },
  },
  itake: {
    name: 'iTake',
    about: 'On macOS 15 or later, import the .itup file into iTake.',
    download: () => 'Download config',
    downloaded: {
      title: 'iTake config downloaded',
      description: 'Open the .itup file and confirm Import in iTake.',
    },
  },
  flameshot: {
    name: 'Flameshot',
    about: 'On Linux, run the script with Bash.',
    download: () => 'Download script',
    downloaded: {
      title: 'Flameshot script downloaded',
      description:
        'Run with Bash to capture and upload. The script includes setup instructions.',
    },
  },
  spectacle: {
    name: 'Spectacle',
    about: 'On KDE Plasma, run the screenshot or recording script with Bash.',
    download: ({ spectacle }) =>
      `Download ${spectacle.scriptType === 'recording' ? 'recording' : 'screenshot'} script`,
    downloaded: {
      title: 'Spectacle script downloaded',
      description:
        'Run with Bash to capture and upload. The script includes setup instructions.',
    },
  },
  bash: {
    name: 'Bash script',
    about: 'Pass a file path to the script, as in bash upload.sh photo.png.',
    download: () => 'Download script',
    downloaded: {
      title: 'Bash script downloaded',
      description: 'Run the downloaded script with Bash and a file path.',
    },
  },
}

/** A tool's name, or what to call a connection made for one no longer known. */
export const toolName = (tool: UploaderClientId | null) =>
  tool ? TOOL_COPY[tool].name : 'Screenshot tool'
