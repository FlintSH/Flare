import React from 'react'

import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ToolOptions } from '@/components/profile/tools/tool-options'
import {
  DEFAULT_TOOL_SWITCHES,
  type ToolSwitches,
} from '@/components/profile/tools/tool-switches'

import { saveResponseAsFile } from '@/lib/client/save-file'
import { uploaderClients } from '@/lib/uploads/uploader-clients'
import {
  SPECTACLE_CAPTURE_MODES,
  SPECTACLE_RECORDING_MODES,
  type UploaderClientId,
} from '@/lib/uploads/uploader-clients/catalog'

vi.mock('@/components/shared/image', () => ({
  default: () => null,
  Image: () => null,
}))

describe('the options of a screenshot tool', () => {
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

  it('lists the iTake uploader under the connection name', () => {
    expect(form('itake')).toContain('Flare — Work laptop')
  })

  it('offers Spectacle the modes of the script type chosen', () => {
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
