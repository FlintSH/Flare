import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import {
  type HistoryRow,
  checksum,
  failedRows,
  historyStatus,
  pendingMigrations,
  readMigrations,
} from '@/lib/database/migrations/history'

const folder = (...names: string[]) =>
  names.map((name) => ({ name, script: 'SELECT 1' }))

const row = (name: string, state: Partial<HistoryRow> = {}): HistoryRow => ({
  id: name,
  name,
  startedAt: '2026-12-22 10:00:00.000000 UTC',
  finished: true,
  rolledBack: false,
  ...state,
})
const failed = (name: string) => row(name, { finished: false })
const rolledBack = (name: string) =>
  row(name, { finished: false, rolledBack: true })

const names = (migrations: { name: string }[]) => migrations.map((m) => m.name)

describe('readMigrations', () => {
  let dir: string | undefined
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true })
    dir = undefined
  })

  it('reads the folders in order and leaves other files alone', async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'flare-migrations-'))
    for (const name of ['20260102000000_b', '20260101000000_a', '3_empty'])
      await mkdir(path.join(dir, name))
    await writeFile(path.join(dir, 'migration_lock.toml'), '')
    for (const name of ['20260101000000_a', '20260102000000_b'])
      await writeFile(path.join(dir, name, 'migration.sql'), `-- ${name}\n`)

    expect(await readMigrations(dir)).toEqual([
      { name: '20260101000000_a', script: '-- 20260101000000_a\n' },
      { name: '20260102000000_b', script: '-- 20260102000000_b\n' },
      { name: '3_empty', script: null },
    ])
  })

  it('finds none in a folder that is not there', async () => {
    expect(await readMigrations('/nonexistent/migrations')).toEqual([])
  })
})

it('records the same checksum as Prisma: SHA-256 of the file', () => {
  expect(checksum('SELECT 1;\n')).toBe(
    'b4e0497804e46e0a0b0b8c31975b062152d551bac49c3c2e80932567b4085dcd'
  )
})

describe('pendingMigrations', () => {
  it('returns what the database has no row for, in order', () => {
    expect(
      names(pendingMigrations(folder('1', '2', '3', '4'), [row('1'), row('3')]))
    ).toEqual(['2', '4'])
  })

  it('applies one again that was rolled back, but not twice', () => {
    expect(names(pendingMigrations(folder('1'), [rolledBack('1')]))).toEqual([
      '1',
    ])
    expect(pendingMigrations(folder('1'), [rolledBack('1'), row('1')])).toEqual(
      []
    )
  })

  it('ignores migrations of another version of Flare', () => {
    expect(
      names(pendingMigrations(folder('1', '2'), [row('1'), row('9')]))
    ).toEqual(['2'])
  })
})

it('counts a migration as failed until it is resolved', () => {
  expect(
    names(failedRows([row('1'), rolledBack('2'), failed('2'), failed('3')]))
  ).toEqual(['2', '3'])
})

describe('historyStatus', () => {
  it('finds nothing to say about a database that is up to date', () => {
    expect(historyStatus(folder('1', '2'), [row('1'), row('2')])).toEqual({
      missing: [],
      unknown: [],
      failed: [],
      lastCommon: null,
    })
  })

  it('tells what each side lacks, and where they part', () => {
    expect(
      historyStatus(folder('1', '2', '4'), [row('1'), failed('2'), row('3')])
    ).toEqual({
      missing: ['4'],
      unknown: ['3'],
      failed: ['2'],
      lastCommon: '2',
    })
  })

  it('knows no common migration when the first one is missing', () => {
    expect(historyStatus(folder('1'), []).lastCommon).toBeNull()
  })
})
