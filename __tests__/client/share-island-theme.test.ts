// @vitest-environment jsdom
import { act } from 'react'

import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * A share page shows the instance's theme, which its head script applies
 * before the island loads. The island must keep that mode even when the
 * browser saved another one for the visitor's dashboard.
 */

// The island creates its React roots when it loads, so record them here and
// unmount them after each test. A root left mounted keeps waiting on its lazy
// chunks and fetches. If one finishes after the file ends, React's scheduler
// reads `window` after vitest has removed the jsdom window.
const roots = vi.hoisted((): Root[] => [])
vi.mock('react-dom/client', async (importOriginal) => {
  const client = await importOriginal<typeof import('react-dom/client')>()
  return {
    ...client,
    createRoot: (...args: Parameters<typeof client.createRoot>) => {
      const root = client.createRoot(...args)
      roots.push(root)
      return root
    },
  }
})

const answers: Record<string, unknown> = {
  '/api/files/f1/ocr': {
    success: true,
    text: 'Launch checklist',
    confidence: 97,
  },
}

function respond(url: string) {
  const body = answers[url]
  return body === undefined
    ? new Response('a,b\n1,2\n', { headers: { 'Content-Type': 'text/csv' } })
    : Response.json(body)
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  vi.resetModules()
  // What the page's head script did for an instance in dark mode.
  document.documentElement.className = 'dark'
  document.documentElement.style.colorScheme = 'dark'
  // The visitor picked light for their own dashboard.
  localStorage.setItem('theme', 'light')
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => respond(String(input)))
  )
})

afterEach(async () => {
  await act(async () => {
    for (const root of roots.splice(0)) root.unmount()
  })
  document.body.innerHTML = ''
  localStorage.clear()
})

const mode = () => [...document.documentElement.classList].sort()

function spreadsheet() {
  const props = {
    file: {
      id: 'f2',
      name: 'data.csv',
      urlPath: '/owner/data.csv',
      visibility: 'PUBLIC',
      mimeType: 'text/csv',
      kind: 'csv',
    },
  }
  document.body.innerHTML = `<div id="flare-share-island" data-props='${JSON.stringify(props)}'>
    <div role="status">Loading spreadsheet…</div>
  </div>`
}

describe('share island', { timeout: 20_000 }, () => {
  it('leaves the server’s loading message in place until the viewer arrives', async () => {
    spreadsheet()
    const loading = document.querySelector('[role="status"]')
    const viewer = Promise.withResolvers<void>()
    vi.doMock('@/components/file/viewer/viewers/csv-viewer', async () => {
      await viewer.promise
      return { CsvViewer: () => 'Spreadsheet ready' }
    })
    try {
      await act(async () => {
        await import('@/client/share-island')
      })
      expect(document.querySelector('[role="status"]')).toBe(loading)
    } finally {
      await act(async () => {
        viewer.resolve()
        await vi.dynamicImportSettled()
      })
      vi.doUnmock('@/components/file/viewer/viewers/csv-viewer')
    }
    expect(document.body.textContent).toContain('Spreadsheet ready')
  })

  it('keeps the instance’s mode when a viewer mounts', async () => {
    spreadsheet()
    await act(async () => {
      await import('@/client/share-island')
    })
    await act(() => vi.dynamicImportSettled())
    // The spreadsheet viewer loads lazily, so wait until it shows the file.
    await vi.waitFor(
      () =>
        expect(
          [...document.querySelectorAll('th')].map((th) => th.textContent)
        ).toEqual(['a', 'b']),
      { timeout: 10_000 }
    )
    expect(mode()).toEqual(['dark'])
    expect(document.documentElement.style.colorScheme).toBe('dark')
    expect(localStorage.getItem('theme')).toBe('light')
  })

  it('keeps the instance’s mode when Extract text opens its dialog', async () => {
    const island = await import('@/client/share-island')
    await act(async () => {
      island.openOcrDialog({ url: '/api/files/f1/ocr', filename: 'note.png' })
    })
    await act(() => vi.dynamicImportSettled())
    await vi.waitFor(
      () => expect(document.body.textContent).toContain('Launch checklist'),
      { timeout: 10_000 }
    )
    expect(document.body.textContent).toContain('Extracted text: note.png')
    expect(mode()).toEqual(['dark'])
    expect(localStorage.getItem('theme')).toBe('light')
  })
})
