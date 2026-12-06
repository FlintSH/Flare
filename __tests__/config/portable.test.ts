import { Prisma } from '@prisma/client'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { DEFAULT_CONFIG, configSchema } from '@/lib/config'
import {
  ConfigFileError,
  applyConfigFileAtStartup,
  configFileDigest,
} from '@/lib/config/config-file'
import {
  PORTABLE_LABELS,
  PORTABLE_PATHS,
  exportSettings,
  isPinnedPath,
  portableChanges,
  readPortableSettings,
  strayKey,
  valueAt,
  withPortableValues,
} from '@/lib/config/portable'

describe('a settings file', () => {
  it('exports every portable setting and reads back the same values', () => {
    const exported = exportSettings(DEFAULT_CONFIG)
    expect(exported.version).toBe(1)
    const { values } = readPortableSettings(structuredClone(exported))
    expect([...values.keys()]).toEqual(PORTABLE_PATHS)
    for (const path of PORTABLE_PATHS)
      expect(values.get(path)).toEqual(valueAt(DEFAULT_CONFIG.settings, path))
  })

  it('never carries secrets, storage targets, email or appearance', () => {
    const text = JSON.stringify(exportSettings(DEFAULT_CONFIG))
    for (const key of ['s3', 'email', 'customization', 'appearance', 'oauth'])
      expect(text).not.toContain(`"${key}"`)
  })

  it('names every setting it can hold', () => {
    expect(Object.keys(PORTABLE_LABELS).sort()).toEqual(
      [...PORTABLE_PATHS].sort()
    )
  })

  it('may set only some settings', () => {
    const { values } = readPortableSettings({
      version: 1,
      settings: { general: { features: { pastes: false } } },
    })
    expect([...values]).toEqual([['general.features.pastes', false]])
  })

  it.each([
    [
      'a key beside settings',
      { version: 1, settings: {}, appearance: {} },
      'it also has appearance',
    ],
    ['another version', { version: 2, settings: {} }, 'this one is 2'],
    [
      'a setting it can’t change',
      { version: 1, settings: { general: { storage: { provider: 's3' } } } },
      "general.storage.provider isn't",
    ],
    [
      'a section it can’t change',
      { version: 1, settings: { email: {} } },
      "email isn't",
    ],
    [
      'a revision that isn’t a whole number',
      { version: 1, revision: 1.5, settings: {} },
      'revision must be',
    ],
  ])('refuses %s, by name', (_case, input, message) => {
    expect(() => readPortableSettings(input)).toThrow(message)
  })

  it('needs a revision when it is a config file', () => {
    expect(() =>
      readPortableSettings(
        { version: 1, settings: {} },
        { requireRevision: true }
      )
    ).toThrow('A config file needs a revision')
  })

  it('reports only the settings it changes', () => {
    const { values } = readPortableSettings({
      version: 1,
      settings: {
        general: {
          frontDoor: 'welcome',
          features: { pastes: true },
          storage: { maxUploadSize: { value: 2, unit: 'GB' } },
        },
      },
    })
    const next = withPortableValues(DEFAULT_CONFIG, values)
    // Pastes are already on, so only two change.
    expect(portableChanges(DEFAULT_CONFIG, next, values.keys())).toEqual([
      { path: 'general.frontDoor', from: 'signIn', to: 'welcome' },
      {
        path: 'general.storage.maxUploadSize',
        from: DEFAULT_CONFIG.settings.general.storage.maxUploadSize,
        to: { value: 2, unit: 'GB' },
      },
    ])
    // The source is never changed.
    expect(DEFAULT_CONFIG.settings.general.frontDoor).toBe('signIn')
  })

  it('has the same digest whatever order its settings are written in', () => {
    const a = readPortableSettings({
      version: 1,
      settings: { general: { frontDoor: 'welcome', ocr: { enabled: false } } },
    }).values
    const b = readPortableSettings({
      version: 1,
      settings: { general: { ocr: { enabled: false }, frontDoor: 'welcome' } },
    }).values
    expect(configFileDigest(a)).toBe(configFileDigest(b))
    const size = (value: object) =>
      readPortableSettings({
        version: 1,
        settings: { general: { storage: { maxUploadSize: value } } },
      }).values
    expect(configFileDigest(size({ value: 2, unit: 'GB' }))).toBe(
      configFileDigest(size({ unit: 'GB', value: 2 }))
    )
    expect(configFileDigest(size({ value: 2, unit: 'GB' }))).not.toBe(
      configFileDigest(size({ value: 3, unit: 'GB' }))
    )
  })

  it('names a key inside a value that the settings schema would drop', () => {
    const { values } = readPortableSettings({
      version: 1,
      settings: {
        general: {
          frontDoor: 'welcome',
          storage: { maxUploadSize: { value: 2, unit: 'GB', units: 'MB' } },
        },
      },
    })
    const parsed = configSchema.parse(
      withPortableValues(DEFAULT_CONFIG, values)
    )
    expect(strayKey(values, parsed)).toBe('general.storage.maxUploadSize.units')
    values.set('general.storage.maxUploadSize', { value: 2, unit: 'GB' })
    expect(strayKey(values, parsed)).toBeNull()
  })
})

describe('a pinned setting', () => {
  it('covers the setting, what is inside it, and what holds it', () => {
    const pinned = ['general.storage.maxUploadSize', 'general.frontDoor']
    expect(isPinnedPath(pinned, 'general.frontDoor')).toBe(true)
    expect(isPinnedPath(pinned, 'general.storage.maxUploadSize.unit')).toBe(
      true
    )
    expect(isPinnedPath(pinned, 'general.storage')).toBe(true)
    expect(isPinnedPath(pinned, 'general.storage.quotas')).toBe(false)
    expect(isPinnedPath(pinned, 'general.front')).toBe(false)
  })
})

describe('applying the config file at startup', () => {
  let dir: string
  let file: string
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'flare-config-file-'))
    file = join(dir, 'flare.json')
    await writeFile(
      file,
      JSON.stringify({
        version: 1,
        revision: 1,
        settings: { general: { frontDoor: 'welcome' } },
      })
    )
  })
  afterAll(() => rm(dir, { recursive: true, force: true }))

  const unreachable = () =>
    new Prisma.PrismaClientKnownRequestError('Can’t reach database server', {
      code: 'P1001',
      clientVersion: 'test',
    })

  it('waits for the database while it starts', async () => {
    const transaction = vi
      .fn()
      .mockRejectedValueOnce(unreachable())
      .mockRejectedValueOnce(unreachable())
      .mockResolvedValue({ kind: 'current', revision: 1 })
    await expect(
      applyConfigFileAtStartup(
        { FLARE_CONFIG_FILE: file },
        { retry: 1, client: { $transaction: transaction } as never }
      )
    ).resolves.toEqual({ kind: 'current', revision: 1 })
    expect(transaction).toHaveBeenCalledTimes(3)
  })

  it('gives up when the database never answers', async () => {
    const transaction = vi.fn().mockRejectedValue(unreachable())
    await expect(
      applyConfigFileAtStartup(
        { FLARE_CONFIG_FILE: file },
        { wait: 5, retry: 1, client: { $transaction: transaction } as never }
      )
    ).rejects.toThrow('Can’t reach database server')
  })

  it('stops at once for a file it can’t read', async () => {
    const transaction = vi.fn()
    await expect(
      applyConfigFileAtStartup(
        { FLARE_CONFIG_FILE: join(dir, 'missing.json') },
        { client: { $transaction: transaction } as never }
      )
    ).rejects.toThrow(ConfigFileError)
    expect(transaction).not.toHaveBeenCalled()
  })

  it('keeps releasing held settings in the background until the database answers', async () => {
    const transaction = vi
      .fn()
      .mockRejectedValueOnce(unreachable())
      .mockRejectedValueOnce(unreachable())
      .mockResolvedValue({ kind: 'unpinned', paths: 2 })
    await expect(
      applyConfigFileAtStartup(
        {},
        { retry: 1, client: { $transaction: transaction } as never }
      )
    ).resolves.toBeNull()
    await vi.waitFor(() => expect(transaction).toHaveBeenCalledTimes(3))
  })

  it('doesn’t wait for the database without a file', async () => {
    const transaction = vi.fn(() => new Promise(() => {}))
    await expect(
      applyConfigFileAtStartup(
        {},
        { client: { $transaction: transaction } as never }
      )
    ).resolves.toBeNull()
  })
})
