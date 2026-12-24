// @vitest-environment jsdom
import { createElement } from 'react'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { TagManager } from '@/components/tags/tag-manager'
import {
  deleteTagQuestion,
  ruleAppliedToast,
  ruleOfferLine,
  savesNewRule,
} from '@/components/tags/tag-rules'

import type { TagView } from '@/lib/tags/constants'

import { savedUses, usedByLine } from '@/hooks/use-saved-uses'

const harness = vi.hoisted(() => ({
  permissions: [] as string[],
  toast: vi.fn(),
}))

vi.mock('@/lib/auth/client', () => ({
  useSession: () => ({
    status: 'authenticated',
    data: {
      user: {
        id: 'ada',
        sessionId: 'ada-browser',
        permissions: harness.permissions,
      },
    },
  }),
}))

vi.mock('@/hooks/use-toast', () => ({
  useToast: () => ({ toast: harness.toast }),
}))

const draft = (
  automatic: boolean,
  source: 'filename' | 'ocr' = 'filename',
  phrase = 'invoice'
) => ({ automatic, source, phrase })

const saved = { ruleSource: 'filename' as const, ruleText: 'invoice' }
const plain = { ruleSource: null, ruleText: null }

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })

function mountManager(element: React.ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, retryOnMount: false } },
  })
  return render(createElement(QueryClientProvider, { client }, element))
}

beforeEach(() => {
  harness.permissions = [
    'tags.manage',
    'files.update',
    'uploadProfiles.manage',
    'tokens.manage',
  ]
  harness.toast.mockReset()
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  )
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('savesNewRule', () => {
  it('is true for a new tag that has a rule', () => {
    expect(savesNewRule(null, draft(true))).toBe(true)
  })

  it('is false without a rule', () => {
    expect(savesNewRule(null, draft(false))).toBe(false)
    // The rule was switched off: nothing to apply.
    expect(savesNewRule(saved, draft(false))).toBe(false)
  })

  it('is true when a tag gets its first rule', () => {
    expect(savesNewRule(plain, draft(true))).toBe(true)
  })

  it('is true when the rule matches something else', () => {
    expect(savesNewRule(saved, draft(true, 'filename', 'receipt'))).toBe(true)
    expect(savesNewRule(saved, draft(true, 'ocr'))).toBe(true)
  })

  it('is false when only the name changed', () => {
    expect(savesNewRule(saved, draft(true))).toBe(false)
    // The phrase is saved trimmed, so spaces around it are no change.
    expect(savesNewRule(saved, draft(true, 'filename', '  invoice '))).toBe(
      false
    )
  })
})

describe('ruleAppliedToast', () => {
  it('counts the files tagged', () => {
    expect(ruleAppliedToast(1)).toEqual({
      title: 'Rule applied',
      description: '1 file tagged. Tags you removed were left alone.',
    })
    expect(ruleAppliedToast(3).description).toBe(
      '3 files tagged. Tags you removed were left alone.'
    )
    expect(ruleAppliedToast(0).description).toBe(
      '0 files tagged. Tags you removed were left alone.'
    )
  })

  it('mentions no removals for a tag that is new', () => {
    expect(ruleAppliedToast(2, true).description).toBe('2 files tagged.')
  })
})

describe('ruleOfferLine', () => {
  it('is one sentence that names the tag', () => {
    const line = ruleOfferLine({ name: 'receipts' })
    expect(line).toBe('Files you already have that match get “receipts” too.')
    expect(line.match(/[.?!]/g)).toHaveLength(1)
  })
})

describe('deleteTagQuestion', () => {
  it('mentions the rule only for a tag that has one', () => {
    expect(
      deleteTagQuestion({ name: 'receipts', ruleSource: 'filename' })
    ).toBe(
      'Delete “receipts” and its rule? Files with this tag aren’t deleted.'
    )
    expect(deleteTagQuestion({ name: 'plain', ruleSource: null })).toBe(
      'Delete “plain”? Files with this tag aren’t deleted.'
    )
  })
})

describe('in-use line (savedUses / usedByLine)', () => {
  const lists = {
    profiles: {
      defaultProfileId: 'p-default',
      profiles: [
        {
          id: 'p-default',
          name: 'Default',
          options: { tagIds: ['t-used'], folderId: 'f-inbox' },
        },
        {
          id: 'p-blog',
          name: 'Blog',
          options: { tagIds: ['t-used'], folderId: 'f-sub' },
        },
      ],
    },
    connections: [
      {
        name: 'ShareX',
        uploadOptions: { tagIds: ['t-used'], folderId: 'f-inbox' },
        revokedAt: null,
      },
      {
        name: 'Old CLI',
        uploadOptions: { tagIds: ['t-used'], folderId: 'f-inbox' },
        revokedAt: '2026-01-01T00:00:00.000Z',
      },
    ],
  }

  it('lists the Default first, then other profiles and active connections, skipping revoked tokens', () => {
    expect(savedUses(lists, { tagId: 't-used' })).toEqual([
      'the Default',
      'Blog',
      'ShareX',
    ])
    expect(savedUses(lists, { folderId: 'f-inbox' })).toEqual([
      'the Default',
      'ShareX',
    ])
    expect(savedUses(lists, { folderId: 'f-unused' })).toEqual([])
  })

  it('formats 0, 1, 2 and 3+ names into one sentence', () => {
    expect(usedByLine([])).toBeNull()
    expect(usedByLine(['ShareX'])).toBe('Used by ShareX.')
    expect(usedByLine(['the Default', 'ShareX'])).toBe(
      'Used by the Default and ShareX.'
    )
    expect(usedByLine(['the Default', 'Blog', 'ShareX'])).toBe(
      'Used by the Default, Blog and 1 more.'
    )
  })
})

describe('TagManager UI', () => {
  const ruledTag: TagView = {
    id: 't-ruled',
    name: 'receipts',
    fileCount: 2,
    ruleSource: 'filename',
    ruleText: 'invoice',
  }
  const plainTag: TagView = {
    id: 't-plain',
    name: 'plain',
    fileCount: 0,
    ruleSource: null,
    ruleText: null,
  }

  it('shows the one-sentence rule offer after saving a new rule and applies it on confirm', async () => {
    const applied: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, init?: RequestInit) => {
        if (input === '/api/tags' && init?.method === 'POST')
          return json({ data: ruledTag })
        if (input === '/api/tags/t-ruled/apply' && init?.method === 'POST') {
          applied.push(input)
          return json({ data: { count: 3 } })
        }
        return json({ data: [plainTag] })
      })
    )
    const onOpenChange = vi.fn()
    mountManager(
      createElement(TagManager, {
        open: true,
        startNew: true,
        onOpenChange,
        onDeleted: vi.fn(),
      })
    )

    fireEvent.change(screen.getByLabelText('Name'), {
      target: { value: 'receipts' },
    })
    fireEvent.click(screen.getByRole('switch', { name: /Add automatically/ }))
    fireEvent.change(screen.getByLabelText('Text to match'), {
      target: { value: 'invoice' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Create tag' }))

    expect(
      await screen.findByText(
        'Files you already have that match get “receipts” too.'
      )
    ).toBeTruthy()
    fireEvent.click(
      screen.getByRole('button', { name: 'Apply to existing files' })
    )
    await waitFor(() => expect(applied).toEqual(['/api/tags/t-ruled/apply']))
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('shows the in-use line and mentions the rule only when deleting a ruled tag', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string) => {
        if (input === '/api/upload-profiles')
          return json({
            data: {
              defaultProfileId: 'p-default',
              profiles: [
                {
                  id: 'p-default',
                  name: 'Default',
                  options: { tagIds: ['t-ruled', 't-plain'] },
                },
              ],
            },
          })
        if (input === '/api/integrations')
          return json({
            data: {
              tokens: [
                {
                  name: 'ShareX',
                  uploadOptions: { tagIds: ['t-ruled'] },
                  revokedAt: null,
                },
              ],
            },
          })
        return json({ data: [ruledTag, plainTag] })
      })
    )
    mountManager(
      createElement(TagManager, {
        open: true,
        onOpenChange: vi.fn(),
        onDeleted: vi.fn(),
      })
    )

    fireEvent.click(await screen.findByRole('button', { name: /receipts/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Delete tag…' }))
    expect(
      await screen.findByText(
        'Delete “receipts” and its rule? Files with this tag aren’t deleted.'
      )
    ).toBeTruthy()
    expect(
      await screen.findByText('Used by the Default and ShareX.')
    ).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    fireEvent.click(await screen.findByRole('button', { name: /plain/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Delete tag…' }))
    expect(
      await screen.findByText(
        'Delete “plain”? Files with this tag aren’t deleted.'
      )
    ).toBeTruthy()
    expect(await screen.findByText('Used by the Default.')).toBeTruthy()
  })

  it('omits the in-use line when the role cannot read profiles or connections', async () => {
    harness.permissions = ['tags.manage']
    const fetchMock = vi.fn(async (_input: string) =>
      json({ data: [plainTag] })
    )
    vi.stubGlobal('fetch', fetchMock)
    mountManager(
      createElement(TagManager, {
        open: true,
        onOpenChange: vi.fn(),
        onDeleted: vi.fn(),
      })
    )

    fireEvent.click(await screen.findByRole('button', { name: /plain/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Delete tag…' }))
    expect(
      await screen.findByText(
        'Delete “plain”? Files with this tag aren’t deleted.'
      )
    ).toBeTruthy()
    expect(screen.queryByText(/^Used by/)).toBeNull()
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(['/api/tags'])
  })
})
