import {
  SHARE_ISLAND_OCR_EXPORT,
  setAssetManifestForTest,
} from '@/server/html/manifest'
import { renderNotFoundPage } from '@/server/html/not-found'
import { renderFileSharePage } from '@/server/html/share-file'
import { renderSharedFolderPage } from '@/server/html/share-folder'
import { renderSpaShell } from '@/server/html/shell'
// @ts-expect-error -- jsdom ships no type declarations
import { JSDOM, VirtualConsole } from 'jsdom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  checkerClassName,
  checkerToneFromPixels,
} from '@/components/file/checker-tone'

import { configureAuditWriter } from '@/lib/audit'
import { DEFAULT_CONFIG } from '@/lib/config'

/**
 * Share pages are plain HTML with small inline scripts. These tests open the
 * rendered page in jsdom, which runs those scripts the way a browser does.
 */

const mocks = vi.hoisted(() => ({
  file: undefined as unknown,
  folder: undefined as { id: string; name: string } | undefined,
  sharedFiles: [] as unknown[],
  themeMode: 'dark' as 'dark' | 'light' | 'system',
}))

const image = {
  id: 'share-page-scripts-image',
  name: 'Whiteboard.png',
  urlPath: '/owner/whiteboard.png',
  visibility: 'PUBLIC',
  password: null,
  userId: 'owner',
  mimeType: 'image/png',
  // Megabytes, as stored.
  size: 0.5,
  views: 0,
  uploadedAt: new Date('2026-10-01T00:00:00Z'),
  path: 'uploads/owner/whiteboard.png',
  uploadOptions: null,
  folderId: null,
  user: { name: 'Alex Rivera', image: null as string | null, preferences: {} },
}
const pdf = {
  ...image,
  id: 'share-page-scripts-pdf',
  name: 'Field guide.pdf',
  urlPath: '/owner/field-guide.pdf',
  mimeType: 'application/pdf',
  path: 'uploads/owner/field-guide.pdf',
}

vi.mock('@/lib/auth', () => ({ getAccessSession: async () => null }))
vi.mock('@/lib/database/counts', () => ({ countFile: async () => {} }))
vi.mock('@/lib/database/prisma', () => ({
  prisma: {
    file: {
      findUnique: async () => mocks.file,
      update: async () => mocks.file,
    },
    user: { findUnique: async () => null },
    vaultFolder: { findUnique: async () => mocks.folder },
    $queryRaw: async () =>
      mocks.folder
        ? [
            {
              name: mocks.folder.name,
              total: mocks.sharedFiles.length,
              files: mocks.sharedFiles,
            },
          ]
        : [],
  },
}))
vi.mock('@/lib/config', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/config')>()
  const read = async () => {
    const published = actual.DEFAULT_CONFIG.settings.customization.published
    return {
      ...actual.DEFAULT_CONFIG,
      settings: {
        ...actual.DEFAULT_CONFIG.settings,
        customization: {
          ...actual.DEFAULT_CONFIG.settings.customization,
          published: {
            ...published,
            theme: {
              ...published.theme,
              enabled: true,
              defaultMode: mocks.themeMode,
            },
          },
        },
      },
    }
  }
  return { ...actual, getConfig: read, getConfigOrDefaults: read }
})

async function sharePage(file: typeof image) {
  mocks.file = file
  const filename = file.urlPath.split('/').pop()!
  const response = await renderFileSharePage(
    new Request(`http://share.example/owner/${filename}`, {
      headers: { 'x-real-ip': '203.0.113.95' },
    }),
    { userUrlId: 'owner', filename }
  )
  expect(response.status).toBe(200)
  return response.text()
}

interface Visitor {
  /** The mode the dashboard saved for this browser, if any. */
  savedTheme?: string
  prefersDark?: boolean
  /** `navigator.pdfViewerEnabled`; left out, the browser doesn't say. */
  pdfViewer?: boolean
  runScripts?: 'dangerously' | 'outside-only'
  virtualConsole?: unknown
  /** Prepares what jsdom lacks before the page's scripts run. */
  beforeScripts?: (window: PageWindow) => void
}

type PageWindow = Window & typeof globalThis

/** Opens a page the way a browser would. */
function open(html: string, visitor: Visitor = {}): PageWindow {
  return new JSDOM(html, {
    url: 'http://share.example/owner/page',
    runScripts: visitor.runScripts ?? 'dangerously',
    virtualConsole: visitor.virtualConsole,
    beforeParse(window: PageWindow) {
      if (visitor.savedTheme)
        window.localStorage.setItem('theme', visitor.savedTheme)
      window.matchMedia = ((query: string) => ({
        matches: query.includes('dark') && visitor.prefersDark === true,
        media: query,
      })) as unknown as typeof window.matchMedia
      if (visitor.pdfViewer !== undefined)
        Object.defineProperty(window.navigator, 'pdfViewerEnabled', {
          value: visitor.pdfViewer,
          configurable: true,
        })
      visitor.beforeScripts?.(window)
    },
  }).window
}

const themeOf = (window: Window) => ({
  classes: [...window.document.documentElement.classList].sort(),
  colorScheme: window.document.documentElement.style.colorScheme,
})

beforeEach(() => {
  configureAuditWriter(async () => undefined)
  mocks.themeMode = 'dark'
  setAssetManifestForTest({
    'client/main.tsx': { file: 'assets/main-test.js', isEntry: true },
    'client/share-island.tsx': {
      file: 'assets/shareIsland-test.js',
      isEntry: true,
    },
  })
})

afterEach(() => {
  setAssetManifestForTest()
})

describe('share page theme', () => {
  it('shows the instance’s mode to a visitor who chose another for their dashboard', async () => {
    const page = await sharePage(image)
    expect(themeOf(open(page, { savedTheme: 'light' }))).toEqual({
      classes: ['dark'],
      colorScheme: 'dark',
    })

    mocks.themeMode = 'light'
    expect(
      themeOf(open(await sharePage(image), { savedTheme: 'dark' }))
    ).toEqual({ classes: ['light'], colorScheme: 'light' })
  })

  it('follows the device when the instance does, whatever the dashboard saved', async () => {
    mocks.themeMode = 'system'
    const page = await sharePage(image)
    expect(
      themeOf(open(page, { savedTheme: 'dark', prefersDark: false })).classes
    ).toEqual(['light'])
    expect(
      themeOf(open(page, { savedTheme: 'light', prefersDark: true })).classes
    ).toEqual(['dark'])
  })

  it('keeps the not-found page in the instance’s mode too', async () => {
    const page = await (await renderNotFoundPage()).text()
    expect(themeOf(open(page, { savedTheme: 'light' })).classes).toEqual([
      'dark',
    ])
  })

  it('still opens the dashboard in the mode it saved', async () => {
    const response = await renderSpaShell({
      bootstrap: { path: '/dashboard' },
      config: DEFAULT_CONFIG,
    })
    const window = open(await response.text(), { savedTheme: 'light' })
    expect(themeOf(window).classes).toEqual(['light'])
  })
})

describe('image share page', () => {
  const SIZE = 48
  type Pixel = [number, number, number, number]

  /** A sample of a picture painted by `paint(x, y)`. */
  function pixels(paint: (x: number, y: number) => Pixel) {
    const data = new Uint8ClampedArray(SIZE * SIZE * 4)
    for (let y = 0; y < SIZE; y++)
      for (let x = 0; x < SIZE; x++) data.set(paint(x, y), (y * SIZE + x) * 4)
    return data
  }
  const stripes = (ink: [number, number, number]) =>
    pixels((x) => (x % 6 < 2 ? [...ink, 255] : [0, 0, 0, 0]))
  const edge = (width: number, alpha: number) =>
    pixels((x, y) =>
      Math.min(x, y, SIZE - 1 - x, SIZE - 1 - y) < width
        ? [0, 0, 0, alpha]
        : [240, 240, 240, 255]
    )

  /** Opens an image page whose picture decodes when `finish` is called. */
  async function openPicture(read: () => Uint8ClampedArray) {
    const load = Promise.withResolvers<void>()
    const window = open(await sharePage(image), {
      beforeScripts(page) {
        page.HTMLImageElement.prototype.decode = () => load.promise
        page.HTMLCanvasElement.prototype.getContext = (() => ({
          drawImage: () => undefined,
          getImageData: () => ({ data: read() }),
        })) as unknown as typeof page.HTMLCanvasElement.prototype.getContext
      },
    })
    const picture = window.document.querySelector<HTMLImageElement>(
      'main img[src^="/api/files/"]'
    )!
    const settle = async (action: () => void) => {
      action()
      await load.promise.catch(() => undefined)
      await Promise.resolve()
    }
    return {
      picture,
      board: () =>
        [...picture.classList].filter((name) => name.includes('checker')),
      finish: () => settle(load.resolve),
      fail: () => settle(() => load.reject(new Error('broken'))),
    }
  }

  it('shows no checkerboard while the picture loads, or when it fails', async () => {
    const { board, picture, fail } = await openPicture(() =>
      stripes([31, 29, 25])
    )
    expect(board()).toEqual([])
    expect(picture.classList).toContain('ring-1')
    await fail()
    expect(board()).toEqual([])
  })

  it('puts a see-through picture on the board that shows it', async () => {
    const dark = await openPicture(() => stripes([31, 29, 25]))
    await dark.finish()
    expect(dark.board()).toEqual(['bg-checker', 'checker-light'])

    const light = await openPicture(() => stripes([248, 250, 252]))
    await light.finish()
    expect(light.board()).toEqual(['bg-checker', 'checker-dark'])
  })

  it('keeps the board away from photos and window captures', async () => {
    const photo = await openPicture(() => pixels(() => [90, 120, 160, 255]))
    await photo.finish()
    expect(photo.board()).toEqual([])
    expect(photo.picture.classList).toContain('ring-1')

    // A window's shadow reaches the edge, so an outline would box empty space.
    const capture = await openPicture(() => edge(5, 60))
    await capture.finish()
    expect(capture.board()).toEqual([])
    expect(capture.picture.classList).not.toContain('ring-1')
  })

  it('falls back to the theme’s board when the pixels can’t be read', async () => {
    const { board, finish } = await openPicture(() => {
      throw new Error('The canvas has been tainted by cross-origin data.')
    })
    await finish()
    expect(board()).toEqual(['bg-checker'])
  })

  it('keeps the theme’s board without JavaScript', async () => {
    const window = open(await sharePage(image), { runScripts: 'outside-only' })
    expect(
      window.document.querySelector('main img[src^="/api/files/"]')!.classList
    ).toContain('bg-checker')
  })

  it('agrees with the viewer inside the app', async () => {
    const samples = [
      ...[0, 90, 140, 152, 154, 170, 255].map((ink) =>
        stripes([ink, ink, ink])
      ),
      stripes([31, 29, 25]),
      stripes([255, 80, 0]),
      ...[1, 4, 6, 7, 8, 9, 12, 24].flatMap((width) =>
        [0, 60, 127, 128, 200, 242, 243, 255].map((alpha) => edge(width, alpha))
      ),
      pixels(() => [0, 0, 0, 0]),
      pixels((x, y) => ((x * y) % 7 ? [200, 180, 20, 255] : [0, 0, 0, 90])),
    ]
    for (const data of samples) {
      const { board, finish } = await openPicture(() => data)
      await finish()
      expect(board().join(' ')).toBe(
        checkerClassName(checkerToneFromPixels(data, SIZE))
      )
    }
  })
})

describe('PDF share page', () => {
  const card = (window: Window) =>
    window.document.querySelector('[data-flare-pdf-card]')

  it('shows the compact card where the browser can’t show the PDF', async () => {
    const window = open(await sharePage(pdf), { pdfViewer: false })
    const { document } = window
    expect(document.querySelector('object')).toBeNull()
    expect(document.getElementById('flare-pdf-stage')).toBeNull()
    const shown = card(window)!
    expect(shown.closest('object')).toBeNull()
    expect(shown.querySelector('h2')?.textContent).toBe(
      'Open this PDF in a new tab'
    )
    const link = shown.querySelector('a')!
    expect(link.getAttribute('href')).toBe('/api/files/owner/field-guide.pdf')
    expect(link.getAttribute('target')).toBe('_blank')
    expect(link.textContent).toBe('Open PDF in a new tab')
  })

  it('keeps the frame where the browser shows PDFs or doesn’t say', async () => {
    const page = await sharePage(pdf)
    for (const pdfViewer of [true, undefined]) {
      const window = open(page, { pdfViewer })
      const object = window.document.querySelector('#flare-pdf-stage > object')!
      expect(object.getAttribute('type')).toBe('application/pdf')
      expect(object.getAttribute('data')).toBe(
        '/api/files/owner/field-guide.pdf#navpanes=0&view=FitH'
      )
      // The object falls back to the same card on its own.
      expect(card(window)?.closest('object')).toBe(object)
    }
  })
})

describe('Extract text', () => {
  /**
   * jsdom runs no modules, so the page's `import()` of the island is swapped
   * for a stand-in that returns `island`.
   */
  async function clickExtract(island: Record<string, unknown>) {
    const errors: unknown[] = []
    const virtualConsole = new VirtualConsole()
    virtualConsole.on('error', (...args: unknown[]) => errors.push(args))
    const window = open(await sharePage(image), {
      runScripts: 'outside-only',
      virtualConsole,
    })
    const script = [...window.document.querySelectorAll('script')]
      .map((element) => element.textContent ?? '')
      .find((text) => text.includes('data-flare-action'))!
    expect(script).toContain('import(src)')
    const load = vi.fn(async () => island)
    Object.assign(window, { __loadIsland: load })
    window.eval(script.replace('import(src)', 'window.__loadIsland(src)'))

    const button = window.document.querySelector<HTMLButtonElement>(
      '[data-flare-action="ocr"]'
    )!
    button.click()
    expect(button.disabled).toBe(true)
    await vi.waitFor(() => expect(button.disabled).toBe(false))
    return { load, button, errors }
  }

  it('loads the island and opens its dialog for this image', async () => {
    const openDialog = vi.fn()
    const { load, button } = await clickExtract({
      [SHARE_ISLAND_OCR_EXPORT]: openDialog,
    })
    expect(load).toHaveBeenCalledWith('/assets/shareIsland-test.js')
    expect(openDialog).toHaveBeenCalledWith({
      url: '/api/files/share-page-scripts-image/ocr',
      filename: 'Whiteboard.png',
    })
    expect(button.textContent).toContain('Extract text')
  })

  it('reports an island without the dialog instead of doing nothing', async () => {
    const { errors, button } = await clickExtract({})
    expect(errors).toHaveLength(1)
    expect(String(errors[0])).toMatch(/not a function/)
    expect(button.textContent).toContain('Extract text')
  })
})

/**
 * Tailwind's display utilities. Flare's `[hidden]` rule weighs the same as a
 * utility and comes first, so any of these shows an element despite `hidden`
 * unless it applies only `:not([hidden])`.
 */
const DISPLAY_UTILITIES = new Set([
  'block',
  'inline-block',
  'inline',
  'flex',
  'inline-flex',
  'grid',
  'inline-grid',
  'contents',
  'flow-root',
  'list-item',
  'table',
  'inline-table',
  'table-row',
  'table-cell',
])

/** Display utilities on an element that apply even while it's `hidden`. */
const displayDespiteHidden = (element: Element) =>
  [...element.classList].filter(
    (name) =>
      DISPLAY_UTILITIES.has(name.slice(name.lastIndexOf(':') + 1)) &&
      !name.startsWith('[&:not([hidden])]:')
  )

/** Every element that starts out hidden stays out of sight. */
function expectHiddenToHide(document: Document) {
  const shownAnyway = [...document.querySelectorAll('[hidden]')]
    .filter((element) => displayDespiteHidden(element).length > 0)
    .map((element) => element.outerHTML.slice(0, 120))
  expect(shownAnyway).toEqual([])
}

/** The children a visitor sees. */
const visible = (parent: Element) =>
  [...parent.children].filter(
    (child) =>
      !(child as HTMLElement).hidden || displayDespiteHidden(child).length > 0
  )

describe('Uploaded by', () => {
  const withAvatar = {
    ...image,
    user: { ...image.user, image: '/api/avatars/alex-rivera.webp' },
  }

  function avatarOf(window: Window) {
    const label = [...window.document.querySelectorAll('span')].find(
      (span) => span.textContent === 'Uploaded by'
    )!
    const avatar = label.nextElementSibling!
    return { avatar, img: avatar.querySelector('img') }
  }

  it('shows the avatar alone when the uploader has one', async () => {
    const window = open(await sharePage(withAvatar))
    const { avatar, img } = avatarOf(window)
    expect(img?.getAttribute('src')).toBe('/api/avatars/alex-rivera.webp')
    expect(visible(avatar)).toEqual([img])
    expectHiddenToHide(window.document)
  })

  it('shows the initial alone when the avatar fails to load', async () => {
    const window = open(await sharePage(withAvatar))
    const { avatar, img } = avatarOf(window)
    img!.dispatchEvent(new window.Event('error'))
    expect(img!.hidden).toBe(true)
    expect(visible(avatar).map((element) => element.textContent)).toEqual(['A'])
  })

  it('shows the initial when the uploader has no avatar', async () => {
    const window = open(await sharePage(image))
    const { avatar, img } = avatarOf(window)
    expect(img).toBeNull()
    expect(visible(avatar).map((element) => element.textContent)).toEqual(['A'])
  })
})

describe('shared folder thumbnails', () => {
  it('keeps the file icon out of sight until the thumbnail fails', async () => {
    const token = 'shared-folder-thumbnail-token'
    mocks.folder = { id: 'harbor', name: 'Harbor walk' }
    mocks.sharedFiles = [
      {
        id: 'harbor-photo',
        name: 'Harbor.jpg',
        urlPath: '/owner/harbor.jpg',
        mimeType: 'image/jpeg',
        size: 1.2,
        hasPassword: false,
      },
    ]
    const response = await renderSharedFolderPage(
      new Request(`http://share.example/s/folders/${token}`, {
        headers: { 'x-real-ip': '203.0.113.96' },
      }),
      { token }
    )
    expect(response.status).toBe(200)
    const window = open(await response.text())
    const tile = window.document.querySelector('ul img')!.parentElement!
    const thumbnail = tile.querySelector('img')!
    expect(visible(tile)).toEqual([thumbnail])
    expectHiddenToHide(window.document)

    thumbnail.dispatchEvent(new window.Event('error'))
    const shown = visible(tile)
    expect(shown).toHaveLength(1)
    expect(shown[0].querySelector('svg')).not.toBeNull()
  })
})
