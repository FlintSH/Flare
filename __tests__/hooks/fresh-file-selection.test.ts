// @vitest-environment jsdom
import type { FileType } from '@/types/components/file'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useFreshFileSelection } from '@/hooks/use-fresh-file-selection'

import { hookRenderer } from '../fixtures/hook'

const oldFiles = [
  {
    id: 'older',
    name: 'Before.txt',
    size: 10,
    tags: [{ id: 'review', name: 'Review' }],
  },
  { id: 'newer', name: 'Other.txt', size: 20, tags: [] },
] as FileType[]
const freshFiles = [
  { ...oldFiles[1], tags: [{ id: 'review', name: 'Review' }] },
  { ...oldFiles[0], name: 'Renamed.txt', size: 30, tags: [] },
]
type Props = { files: FileType[]; scope: unknown }
const initial: Props = {
  files: oldFiles,
  scope: { folder: 'work', tag: 'review', snapshot: 'old' },
}
const hook = hookRenderer(({ files, scope }: Props) =>
  useFreshFileSelection(files, scope)
)
const render = (props = initial) => hook.render(props)
type RequestState = {
  url: URL
  signal: AbortSignal
  cache?: string
  resolve: (response: Response) => void
  reject: (reason: Error) => void
}
let requests: RequestState[] = []
function complete(index: number, data: unknown = freshFiles, status = 200) {
  requests[index].resolve(new Response(JSON.stringify({ data }), { status }))
}
beforeEach(() => {
  requests = []
  vi.stubGlobal(
    'fetch',
    vi.fn(
      (url: string, options: { signal: AbortSignal; cache?: string }) =>
        new Promise<Response>((resolve, reject) => {
          requests.push({
            url: new URL(url, 'http://localhost'),
            ...options,
            resolve,
            reject,
          })
        })
    )
  )
})
afterEach(() => {
  hook.unmount()
  vi.unstubAllGlobals()
})

describe('fresh retained file selections', () => {
  it('fetches every retained ID without view filters and uses current tags, names, and sizes in selection order', async () => {
    const pending = render().refresh()
    expect([...requests[0].url.searchParams]).toEqual([
      ['ids', 'older,newer'],
      ['limit', '100'],
    ])
    expect(requests[0].cache).toBe('no-store')
    expect(render().loading).toBe(true)
    complete(0)
    expect(await pending).toEqual([freshFiles[1], freshFiles[0]])
    expect(render().loading).toBe(false)
  })
  it('blocks the editor when any selected file disappeared instead of opening a partial selection', async () => {
    const pending = render().refresh()
    complete(0, [freshFiles[0]])
    await expect(pending).rejects.toThrow('Clear your selection')
    expect(render().loading).toBe(false)
  })
  it('blocks stale metadata after HTTP and network failures', async () => {
    let pending = render().refresh()
    complete(0, undefined, 500)
    await expect(pending).rejects.toThrow('Couldn’t refresh selected files')
    pending = render().refresh()
    requests[1].reject(new Error('offline'))
    await expect(pending).rejects.toThrow('offline')
    expect(render().loading).toBe(false)
  })
  it('rejects duplicate or unrelated records even if the response count matches', async () => {
    const pending = render().refresh()
    complete(0, [freshFiles[0], freshFiles[0]])
    await expect(pending).rejects.toThrow('no longer available')
  })
  it.each(['selection', 'filter'])(
    'discards an obsolete response when the %s changes',
    async (change) => {
      const pending = render().refresh()
      const changed = {
        ...initial,
        ...(change === 'selection'
          ? { files: [oldFiles[0]] }
          : { scope: { folder: 'other' } }),
      }
      expect(render(changed).loading).toBe(false)
      expect(requests[0].signal.aborted).toBe(true)
      complete(0)
      expect(await pending).toBeNull()
    }
  )
  it('lets only the latest request finish and keeps its loading state', async () => {
    const first = render().refresh()
    const second = render().refresh()
    expect(requests[0].signal.aborted).toBe(true)
    complete(0)
    expect(await first).toBeNull()
    expect(render().loading).toBe(true)
    complete(1)
    expect(await second).toEqual([freshFiles[1], freshFiles[0]])
    expect(render().loading).toBe(false)
  })
  it('cancels outstanding hydration on unmount', async () => {
    const view = render()
    const pending = view.refresh()
    hook.unmount()
    expect(requests[0].signal.aborted).toBe(true)
    complete(0)
    expect(await pending).toBeNull()
    expect(await view.refresh()).toBeNull()
    expect(requests).toHaveLength(1)
  })
  it('rejects the old selection callback and delayed data after an account/session scope change', async () => {
    const view = render({ ...initial, scope: ['alice', 'first-session'] })
    const pending = view.refresh()
    render({ ...initial, scope: ['alice', 'replacement-session'] })
    expect(requests[0].signal.aborted).toBe(true)
    expect(await view.refresh()).toBeNull()
    complete(0)
    expect(await pending).toBeNull()
    expect(requests).toHaveLength(1)
  })
  it('says whether the files it refreshed are still the selection, for work that finishes later', async () => {
    const opened = render()
    const pending = opened.refresh()
    complete(0)
    const fresh = (await pending)!
    // The refreshed copies replace the selection: same files, same request.
    expect(render({ ...initial, files: fresh }).isCurrent()).toBe(true)
    expect(opened.isCurrent()).toBe(true)

    // Done clears the selection.
    render({ ...initial, files: [] })
    expect(opened.isCurrent()).toBe(false)
    // Selecting the same files again is a new request for whoever asks now.
    const again = render()
    expect(again.isCurrent()).toBe(true)
    // Another filter or another account's library withdraws it too.
    render({ ...initial, scope: { ...(initial.scope as object), tag: null } })
    expect(again.isCurrent()).toBe(false)
  })
})
