// @vitest-environment jsdom
import { act } from 'react'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * A share page shows the instance's theme, which its head script applies
 * before the island loads. The island must keep that mode even when the
 * browser saved another one for the visitor's dashboard.
 */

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
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
  })) as unknown as typeof window.matchMedia
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => respond(String(input)))
  )
})

afterEach(() => {
  document.body.innerHTML = ''
  localStorage.clear()
  vi.unstubAllGlobals()
})

const mode = () => [...document.documentElement.classList].sort()

describe('share island theme', () => {
  it('keeps the instance’s mode when a viewer mounts', async () => {
    document.body.innerHTML = `<div id="flare-share-island" data-props='${JSON.stringify(
      {
        file: {
          id: 'f2',
          name: 'data.csv',
          urlPath: '/owner/data.csv',
          visibility: 'PUBLIC',
          mimeType: 'text/csv',
          kind: 'csv',
        },
      }
    )}'></div>`
    await act(async () => {
      await import('@/client/share-island')
    })
    expect(mode()).toEqual(['dark'])
    expect(document.documentElement.style.colorScheme).toBe('dark')
    expect(localStorage.getItem('theme')).toBe('light')
  })

  it('keeps the instance’s mode when Extract text opens its dialog', async () => {
    const island = await import('@/client/share-island')
    await act(async () => {
      island.openOcrDialog({ url: '/api/files/f1/ocr', filename: 'note.png' })
    })
    await vi.waitFor(() =>
      expect(document.body.textContent).toContain('Launch checklist')
    )
    expect(document.body.textContent).toContain('Extracted text: note.png')
    expect(mode()).toEqual(['dark'])
    expect(localStorage.getItem('theme')).toBe('light')
  })
})
