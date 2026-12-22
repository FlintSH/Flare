import { describe, expect, it } from 'vitest'

import {
  DatabaseError,
  asDatabaseError,
  describeDatabase,
  migrationUrl,
  quoteName,
  schemaOf,
} from '@/lib/database/migrations/connection'

const BASE = 'postgresql://flare:p%40ss@db:5432/flare'

/** The parameters Prisma ends up with: the last one of each name. */
const read = (url: string) =>
  Object.fromEntries(new URL(migrationUrl(url)).searchParams)

describe('migrationUrl', () => {
  it('keeps one connection open for as long as a migration takes', () => {
    expect(
      read(`${BASE}?connection_limit=20&pool_timeout=5&socket_timeout=3`)
    ).toEqual({
      connection_limit: '1',
      single_use_connections: 'false',
      max_connection_lifetime: '0',
      max_idle_connection_lifetime: '0',
      pool_timeout: '0',
      socket_timeout: '0',
      statement_cache_size: '0',
    })
  })

  it('leaves everything else as it was written', () => {
    const url = `${BASE}?schema=a%20b&sslmode=require&host=/var/run/pg`
    expect(migrationUrl(url).startsWith(`${url}&connection_limit=1&`)).toBe(
      true
    )
    expect(migrationUrl(BASE).startsWith(`${BASE}?connection_limit=1&`)).toBe(
      true
    )
    expect(migrationUrl(`${BASE}#note`)).toMatch(/&[^#]+=0#note$/)
  })

  it('ignores the line break an env file can leave at the end', () => {
    expect(migrationUrl(`${BASE} \r\n`)).toBe(migrationUrl(BASE))
  })

  it('leaves a value Prisma refuses where Prisma finds it', () => {
    expect(read(`${BASE}?connection_limit=ten&pool_timeout=5`)).toMatchObject({
      connection_limit: 'ten',
      pool_timeout: '0',
    })
    expect(
      read(`${BASE}?connection_limit=ten&connection_limit=10`)
    ).toMatchObject({ connection_limit: '1' })
  })
})

describe('describeDatabase', () => {
  it('names the database without the credentials', () => {
    expect(describeDatabase(BASE)).toBe(
      'PostgreSQL database "flare", schema "public" at "db:5432"'
    )
    expect(describeDatabase('postgresql://localhost?schema=other')).toBe(
      'PostgreSQL database "postgres", schema "other" at "localhost"'
    )
    expect(
      describeDatabase('postgresql://flare@localhost/flare?host=/run/pg')
    ).toBe('PostgreSQL database "flare", schema "public" at "unix:/run/pg"')
  })

  it('reads the schema like Prisma', () => {
    expect(schemaOf(BASE)).toBe('public')
    expect(schemaOf(`${BASE}?schema=a%20b`)).toBe('a b')
    expect(schemaOf(`${BASE}?schema=one&schema=two`)).toBe('two')
  })
})

it('quotes names', () => {
  expect(quoteName('fl"are')).toBe('"fl""are"')
})

describe('asDatabaseError', () => {
  it("takes PostgreSQL's code and message from a failed raw statement", () => {
    const error = Object.assign(new Error('Raw query failed'), {
      name: 'PrismaClientKnownRequestError',
      code: 'P2010',
      meta: { code: '42P01', message: 'relation "a" does not exist' },
    })
    expect(asDatabaseError(error)).toMatchObject({
      code: '42P01',
      message: 'relation "a" does not exist',
    })
  })

  it('keeps the code of a connection that failed', () => {
    const error = Object.assign(new Error("Can't reach database server"), {
      name: 'PrismaClientInitializationError',
      errorCode: 'P1001',
    })
    expect(asDatabaseError(error)).toMatchObject({
      code: 'P1001',
      message: "Can't reach database server",
    })
  })

  it('leaves its own errors alone and gives others no code', () => {
    const own = new DatabaseError('P3005', 'not empty')
    expect(asDatabaseError(own)).toBe(own)
    const system = Object.assign(new Error('EACCES: permission denied'), {
      code: 'EACCES',
    })
    expect(asDatabaseError(system)).toMatchObject({
      code: undefined,
      message: 'EACCES: permission denied',
    })
  })

  it('keeps the stack of a mistake in the code', () => {
    const { message } = asDatabaseError(new TypeError('x is undefined'))
    expect(message).toContain('TypeError: x is undefined')
    expect(message).toContain('migration-connection.test.ts')
  })
})
