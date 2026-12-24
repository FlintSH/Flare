import React from 'react'

import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { TOOL_COPY } from '@/components/profile/tools/tool-catalog'
import { ToolOptions } from '@/components/profile/tools/tool-options'
import {
  DEFAULT_TOOL_SWITCHES,
  type ToolSwitches,
  hasSwitches,
  switchesFor,
} from '@/components/profile/tools/tool-switches'

import { saveResponseAsFile } from '@/lib/client/save-file'
import { uploaderClients } from '@/lib/uploads/uploader-clients'
import {
  SPECTACLE_CAPTURE_MODES,
  SPECTACLE_RECORDING_MODES,
  UPLOADER_CLIENT_IDS,
  type UploaderClientId,
} from '@/lib/uploads/uploader-clients/catalog'

vi.mock('@/components/shared/image', () => ({
  default: () => null,
  Image: () => null,
}))

describe('the screenshot tools a connection can be made for', () => {
  const recording: ToolSwitches = {
    ...DEFAULT_TOOL_SWITCHES,
    spectacle: { ...DEFAULT_TOOL_SWITCHES.spectacle, scriptType: 'recording' },
  }
  const form = (tool: UploaderClientId, switches = DEFAULT_TOOL_SWITCHES) =>
    renderToStaticMarkup(
      React.createElement(ToolOptions, {
        tool,
        name: 'Work laptop',
        switches,
        onSwitchesChange: () => {},
      })
    )

  it('have a name and a download for every client, in registry order', () => {
    expect(Object.keys(TOOL_COPY)).toEqual(UPLOADER_CLIENT_IDS)
    expect(UPLOADER_CLIENT_IDS.map((id) => TOOL_COPY[id].name)).toEqual([
      'ShareX',
      'iTake',
      'Flameshot',
      'Spectacle',
      'Bash script',
    ])
    expect(
      UPLOADER_CLIENT_IDS.map((id) =>
        TOOL_COPY[id].download(DEFAULT_TOOL_SWITCHES)
      )
    ).toEqual([
      'Download config',
      'Download config',
      'Download script',
      'Download screenshot script',
      'Download script',
    ])
    expect(TOOL_COPY.spectacle.download(recording)).toBe(
      'Download recording script'
    )
  })

  it('send only the switches a tool has, as the tool ships them', () => {
    expect(UPLOADER_CLIENT_IDS.filter(hasSwitches)).toEqual([
      'flameshot',
      'spectacle',
    ])
    for (const id of UPLOADER_CLIENT_IDS)
      expect(switchesFor(id, DEFAULT_TOOL_SWITCHES), id).toEqual(
        hasSwitches(id) ? uploaderClients[id].defaults : undefined
      )
    // What the form holds is what the server's schema for the tool accepts.
    expect(
      uploaderClients.spectacle.options.safeParse(
        switchesFor('spectacle', recording)
      ).success
    ).toBe(true)
  })

  it('show a form only for the tools with something to choose or do', () => {
    expect(form('sharex')).toBe('')
    expect(form('bash')).toBe('')

    const flameshot = form('flameshot')
    expect(flameshot).toContain('Wayland clipboard support')
    expect(flameshot).toContain('Hyprland compatibility')
    for (const command of uploaderClients.flameshot.dependencies(
      DEFAULT_TOOL_SWITCHES.flameshot
    ))
      expect(flameshot, command).toContain(`>${command}<`)

    // iTake lists the uploader under the connection's name.
    expect(form('itake')).toContain('Flare — Work laptop')
  })

  it('offer Spectacle the modes of the script type chosen', () => {
    const labels = (modes: Record<string, { label: string }>) =>
      Object.values(modes).map(({ label }) => label)
    const screenshot = form('spectacle')
    for (const label of labels(SPECTACLE_CAPTURE_MODES))
      expect(screenshot, label).toContain(label)
    expect(screenshot).not.toContain('Recording mode')

    const video = form('spectacle', recording)
    for (const label of labels(SPECTACLE_RECORDING_MODES))
      expect(video, label).toContain(label)
    expect(video).not.toContain('Capture mode')
  })
})

describe('saveResponseAsFile', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  async function save(response: Response, fallbackName: string) {
    const anchor = { href: '', download: '', click: vi.fn(), remove: vi.fn() }
    vi.useFakeTimers()
    vi.stubGlobal('document', {
      createElement: () => anchor,
      body: { appendChild: vi.fn() },
    })
    const revoke = vi.fn()
    vi.stubGlobal(
      'URL',
      Object.assign(class extends URL {}, {
        createObjectURL: () => 'blob:download',
        revokeObjectURL: revoke,
      })
    )
    await saveResponseAsFile(response, fallbackName)
    expect(anchor.click).toHaveBeenCalled()
    expect(revoke).not.toHaveBeenCalled()
    vi.runAllTimers()
    expect(revoke).toHaveBeenCalledWith('blob:download')
    return anchor.download
  }

  it.each([
    [
      'attachment; filename="screenshot-user-itake.itup"',
      'screenshot-user-itake.itup',
    ],
    ['attachment; filename=plain-name.sh', 'plain-name.sh'],
    [
      `attachment; filename="r%C3%A9sum%C3%A9.pdf"; filename*=UTF-8''r%C3%A9sum%C3%A9.pdf`,
      'résumé.pdf',
    ],
  ])('uses the name the server sent in %s', async (header, name) => {
    const response = new Response('file', {
      headers: { 'Content-Disposition': header },
    })
    expect(await save(response, 'flare-itake.itup')).toBe(name)
  })

  it('falls back when the server sent no name', async () => {
    expect(await save(new Response('file'), 'flare-upload.sh')).toBe(
      'flare-upload.sh'
    )
  })
})

describe('Spectacle choices', () => {
  const flags = (modes: Record<string, { flag: string }>) =>
    Object.values(modes).map(({ flag }) => flag)

  it.each([
    ['capture', SPECTACLE_CAPTURE_MODES],
    ['recording', SPECTACLE_RECORDING_MODES],
  ])('each %s choice makes a different capture', (_, modes) => {
    expect(new Set(flags(modes)).size).toBe(flags(modes).length)
  })

  it('records a whole screen through one choice', () => {
    const options = (recordingMode: string) =>
      uploaderClients.spectacle.options.safeParse({
        ...uploaderClients.spectacle.defaults,
        scriptType: 'recording',
        recordingMode,
      }).success
    expect(options('current')).toBe(true)
    expect(options('fullscreen')).toBe(false)
  })
})
