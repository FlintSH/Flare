import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { defaultsWritten } from '@/lib/client/profile'
import {
  DEFAULT_NAME_TAKEN,
  DEFAULT_PROFILE_NAME,
  createUploadProfile,
  isDefaultName,
  saveDefaultUploadSettings,
  saveUploadProfile,
} from '@/lib/client/upload-settings'

const fetchMock = vi.fn<typeof fetch>()

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

const profile = (
  id: string,
  name: string,
  options = {},
  updatedAt = '2026-12-01T00:00:00.000Z'
) => ({ id, name, options, updatedAt })

/** Every request sent so far: its method, path and JSON body. */
const sent = () =>
  fetchMock.mock.calls.map(([url, init]) => ({
    method: init?.method ?? 'GET',
    url: String(url),
    body: init?.body ? JSON.parse(String(init.body)) : undefined,
  }))

const answer = (data: unknown, status = 200) =>
  fetchMock.mockResolvedValueOnce(Response.json({ data }, { status }))

describe('createUploadProfile', () => {
  it('makes a profile without touching the default', async () => {
    const before = defaultsWritten.profile
    answer(profile('p1', 'Blog', { visibility: 'PUBLIC' }), 201)
    await expect(
      createUploadProfile({ name: 'Blog', options: { visibility: 'PUBLIC' } })
    ).resolves.toMatchObject({ id: 'p1' })
    expect(sent()).toEqual([
      {
        method: 'POST',
        url: '/api/upload-profiles',
        body: { name: 'Blog', options: { visibility: 'PUBLIC' } },
      },
    ])
    expect(defaultsWritten.profile).toBe(before)
  })

  it('makes it the default in the same request when asked', async () => {
    const before = defaultsWritten.profile
    answer(profile('p1', 'Blog'), 201)
    await createUploadProfile({ name: 'Blog', options: {}, makeDefault: true })
    expect(sent()[0].body).toEqual({
      name: 'Blog',
      options: {},
      makeDefault: true,
    })
    expect(defaultsWritten.profile).toBe(before + 1)
  })

  it('refuses the Default’s name without asking the server', async () => {
    for (const name of ['Default', ' default ', 'DEFAULT'])
      await expect(createUploadProfile({ name, options: {} })).rejects.toThrow(
        DEFAULT_NAME_TAKEN
      )
    expect(fetchMock).not.toHaveBeenCalled()
    expect(isDefaultName('Defaults')).toBe(false)
    expect(isDefaultName('My default')).toBe(false)
  })
})

describe('saveUploadProfile', () => {
  it('sends the revision it read, and keeps the name unless one is given', async () => {
    const blog = profile('p 1', 'Blog')
    answer(blog)
    await saveUploadProfile(blog, { tagIds: ['a'] })
    answer(blog)
    await saveUploadProfile(blog, {}, 'Work')
    expect(sent()).toEqual([
      {
        method: 'PUT',
        url: '/api/upload-profiles/p%201',
        body: {
          name: 'Blog',
          options: { tagIds: ['a'] },
          revision: blog.updatedAt,
        },
      },
      {
        method: 'PUT',
        url: '/api/upload-profiles/p%201',
        body: { name: 'Work', options: {}, revision: blog.updatedAt },
      },
    ])
  })
})

describe('saveDefaultUploadSettings', () => {
  const options = { visibility: 'PRIVATE' as const, folderId: 'folder-a' }

  it('writes into the default profile, and Undo puts its settings back', async () => {
    const current = profile('p1', 'Blog', { tagIds: ['a'] })
    const saved = profile('p1', 'Blog', options, '2026-12-02T00:00:00.000Z')
    answer(saved)
    const result = await saveDefaultUploadSettings(
      { profiles: [current], defaultProfileId: 'p1' },
      options
    )
    expect(result.profile).toEqual(saved)
    expect(sent()).toEqual([
      {
        method: 'PUT',
        url: '/api/upload-profiles/p1',
        body: { name: 'Blog', options, revision: current.updatedAt },
      },
    ])

    answer(current)
    await result.undo()
    expect(sent()[1]).toEqual({
      method: 'PUT',
      url: '/api/upload-profiles/p1',
      // The revision the save answered with, so the Undo isn't refused.
      body: {
        name: 'Blog',
        options: { tagIds: ['a'] },
        revision: saved.updatedAt,
      },
    })
  })

  it('makes a profile named Default the default in one request when there is none', async () => {
    const created = profile('p2', DEFAULT_PROFILE_NAME, options)
    answer(created, 201)
    const result = await saveDefaultUploadSettings(
      { profiles: [profile('p1', 'Blog')], defaultProfileId: null },
      options
    )
    expect(result.profile).toEqual(created)
    expect(sent()).toEqual([
      {
        method: 'POST',
        url: '/api/upload-profiles',
        body: { name: 'Default', options, makeDefault: true },
      },
    ])

    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }))
    await result.undo()
    expect(sent()[1]).toMatchObject({
      method: 'DELETE',
      url: '/api/upload-profiles/p2',
    })
  })

  it('treats a default that is no longer listed as none', async () => {
    answer(profile('p2', DEFAULT_PROFILE_NAME, options), 201)
    await saveDefaultUploadSettings(
      { profiles: [], defaultProfileId: 'gone' },
      options
    )
    expect(sent()[0]).toMatchObject({ method: 'POST' })
  })

  it('reuses a profile already named Default, and Undo restores both', async () => {
    const named = profile('p3', DEFAULT_PROFILE_NAME, { tagIds: ['a'] })
    const saved = profile(
      'p3',
      DEFAULT_PROFILE_NAME,
      options,
      '2026-12-02T00:00:00.000Z'
    )
    answer(saved)
    answer({})
    const result = await saveDefaultUploadSettings(
      { profiles: [named], defaultProfileId: null },
      options
    )
    expect(sent()).toEqual([
      {
        method: 'PUT',
        url: '/api/upload-profiles/p3',
        body: { name: 'Default', options, revision: named.updatedAt },
      },
      {
        method: 'PUT',
        url: '/api/upload-profiles/default',
        body: { profileId: 'p3' },
      },
    ])

    answer({})
    answer(named)
    await result.undo()
    expect(sent().slice(2)).toEqual([
      {
        method: 'PUT',
        url: '/api/upload-profiles/default',
        body: { profileId: null },
      },
      {
        method: 'PUT',
        url: '/api/upload-profiles/p3',
        body: {
          name: 'Default',
          options: { tagIds: ['a'] },
          revision: saved.updatedAt,
        },
      },
    ])
  })

  it('counts one write as it starts, whichever way it saves', async () => {
    const cases = [
      // Into the default profile.
      {
        list: { profiles: [profile('p1', 'Blog')], defaultProfileId: 'p1' },
        answers: [profile('p1', 'Blog', options)],
      },
      // A new profile named Default.
      {
        list: { profiles: [], defaultProfileId: null },
        answers: [profile('p2', DEFAULT_PROFILE_NAME, options)],
      },
      // A profile already named Default: two requests, still one write.
      {
        list: {
          profiles: [profile('p3', DEFAULT_PROFILE_NAME)],
          defaultProfileId: null,
        },
        answers: [profile('p3', DEFAULT_PROFILE_NAME, options), {}],
      },
    ]
    for (const { list, answers } of cases) {
      answers.forEach((data) => answer(data))
      const before = defaultsWritten.profile
      const saving = saveDefaultUploadSettings(list, options)
      // Counted before the server answers: an Undo reads the count here.
      expect(defaultsWritten.profile).toBe(before + 1)
      await saving
      expect(defaultsWritten.profile).toBe(before + 1)
    }
  })

  it('counts each Undo as a write too, as it starts', async () => {
    answer(profile('p3', DEFAULT_PROFILE_NAME, options))
    answer({})
    const { undo } = await saveDefaultUploadSettings(
      {
        profiles: [profile('p3', DEFAULT_PROFILE_NAME)],
        defaultProfileId: null,
      },
      options
    )
    answer({})
    answer(profile('p3', DEFAULT_PROFILE_NAME))
    const before = defaultsWritten.profile
    const undoing = undo()
    expect(defaultsWritten.profile).toBe(before + 1)
    await undoing
    expect(defaultsWritten.profile).toBe(before + 1)
  })

  it('rejects with the server’s reason when the save is refused', async () => {
    fetchMock.mockResolvedValueOnce(
      Response.json(
        { error: 'A profile with that name already exists.' },
        { status: 409 }
      )
    )
    await expect(
      saveDefaultUploadSettings(
        { profiles: [], defaultProfileId: null },
        options
      )
    ).rejects.toThrow('A profile with that name already exists.')
  })
})
