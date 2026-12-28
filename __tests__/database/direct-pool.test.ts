import { describe, expect, it } from 'vitest'

import { planDirectPool, viaDirectPool } from '@/lib/database/pg'

const URL_BASE = 'postgresql://flare:p%40ss%3Aw%2Frd@db.internal:6432/flare_db'

function plan(query = '', poolMax?: string) {
  const setup = planDirectPool(`${URL_BASE}${query}`, poolMax)
  if (!setup.ok) throw new Error(`expected a plan, got: ${setup.reason}`)
  return setup.plan
}

function reason(connectionString: string) {
  const setup = planDirectPool(connectionString)
  if (setup.ok) throw new Error('expected the pool to be off')
  return setup.reason
}

describe('planDirectPool', () => {
  it('passes every connection field to Bun explicitly, decoded, and never the URL parameters', () => {
    expect(planDirectPool(URL_BASE)).toEqual({
      ok: true,
      plan: {
        options: {
          url: 'postgresql://db.internal:6432/',
          hostname: 'db.internal',
          port: 6432,
          username: 'flare',
          password: 'p@ss:w/rd',
          database: 'flare_db',
          connectionTimeout: 10,
        },
        tls: 'prefer',
        verify: false,
        max: 4,
      },
    })
  })

  it.each([
    ['', 'prefer'],
    ['?sslmode=prefer', 'prefer'],
    ['?sslmode=require', 'require'],
    ['?sslmode=disable', 'disable'],
    // Prisma knows only disable and require; any other value means prefer.
    ['?sslmode=verify-full', 'prefer'],
    ['?sslmode=verify-ca', 'prefer'],
    ['?sslmode=allow', 'prefer'],
    ['?sslmode=REQUIRE', 'prefer'],
    // A repeated parameter keeps its last value, as in Prisma.
    ['?sslmode=disable&sslmode=require', 'require'],
  ])('reads %j as TLS mode %s, the way Prisma does', (query, tls) => {
    expect(plan(query)).toMatchObject({ tls, verify: false })
  })

  it('verifies certificates only with sslaccept=strict, against an absolute sslcert', () => {
    expect(plan('?sslmode=require&sslaccept=strict')).toMatchObject({
      tls: 'require',
      verify: true,
    })
    expect(plan('?sslmode=require&sslaccept=strict')).not.toHaveProperty(
      'caFile'
    )
    expect(
      plan('?sslmode=require&sslaccept=strict&sslcert=/etc/flare/ca.pem')
    ).toMatchObject({ verify: true, caFile: '/etc/flare/ca.pem' })
    expect(plan('?sslaccept=accept_invalid_certs')).toMatchObject({
      verify: false,
    })
    // Without strict, Prisma's sslcert changes nothing about verification.
    const relaxed = plan('?sslmode=require&sslcert=ca.pem')
    expect(relaxed.verify).toBe(false)
    expect(relaxed).not.toHaveProperty('caFile')
    expect(
      reason(`${URL_BASE}?sslmode=require&sslaccept=strict&sslcert=ca.pem`)
    ).toMatch(/absolute sslcert/)
  })

  it('leaves out parameters Prisma ignores or keeps to its own pool', () => {
    const relaxed = plan(
      '?sslmode=require&sslrootcert=/certs/rds.pem&channel_binding=prefer&pool_timeout=20&sslpassword=x&sslkey=/k.pem&sslcrl=/c.pem&port=5433&channel_binding=disable'
    )
    expect(relaxed.tls).toBe('require')
    expect(relaxed.options.port).toBe(6432)
    expect(relaxed.options.connection).toBeUndefined()
    expect(relaxed.verify).toBe(false)
  })

  it.each([
    [
      `${URL_BASE}?sslmode=require&sslidentity=/c.p12&sslpassword=x`,
      /client certificate \(sslidentity\)/,
    ],
    [
      `${URL_BASE}?sslmode=require&channel_binding=require`,
      /channel_binding=require/,
    ],
    [`${URL_BASE}?host=db.other`, /socket directory/],
    [`${URL_BASE}?target_session_attrs=read-write`, /target_session_attrs/],
    [`${URL_BASE}?keepalives=1`, /parameter keepalives/],
    // Bun.SQL has no per-query timeout to match Prisma's.
    [`${URL_BASE}?socket_timeout=5`, /parameter socket_timeout/],
    ['mysql://flare:pw@db/flare', /mysql:/],
    ['not a url', /not a URL/],
    ['postgresql://db.internal/flare', /no user name/],
    ['postgresql://flare:%E0%A4%A@db.internal/flare', /decode/],
  ])('turns the pool off for %s', (connectionString, expected) => {
    expect(reason(connectionString)).toMatch(expected)
  })

  it('maps schema, application_name and options to startup parameters', () => {
    expect(
      plan(
        '?schema=tenant%20%22a%22&application_name=flare-web&options=-c+statement_timeout%3D5000'
      ).options.connection
    ).toEqual({
      search_path: '"tenant ""a"""',
      application_name: 'flare-web',
      options: '-c statement_timeout=5000',
    })
  })

  it('turns named prepared statements off for PgBouncer and a zero statement cache', () => {
    expect(plan('?pgbouncer=true').options.prepare).toBe(false)
    expect(plan('?statement_cache_size=0').options.prepare).toBe(false)
    expect(plan('?statement_cache_size=100').options.prepare).toBeUndefined()
  })

  it('reads timeouts and connection lifetimes in seconds', () => {
    expect(plan('?connect_timeout=25').options.connectionTimeout).toBe(25)
    expect(plan('?connect_timeout=0').options.connectionTimeout).toBe(10)
    const lifetimes = plan(
      '?max_connection_lifetime=600&max_idle_connection_lifetime=120'
    ).options
    expect(lifetimes).toMatchObject({ maxLifetime: 600, idleTimeout: 120 })
  })

  it('connects through the socket directory in ?host=, at the URL port', () => {
    const socket = planDirectPool(
      'postgresql://flare:pw@localhost/flare?host=/var/run/postgresql'
    )
    expect(socket).toMatchObject({
      ok: true,
      plan: {
        options: {
          path: '/var/run/postgresql',
          hostname: 'localhost',
          port: 5432,
        },
      },
    })
    expect(
      planDirectPool('postgresql://flare:pw@localhost:6279/flare?host=/sock')
    ).toMatchObject({ plan: { options: { path: '/sock', port: 6279 } } })
  })

  it('keeps to connection_limit unless FLARE_PG_POOL_MAX says otherwise', () => {
    expect(plan().max).toBe(4)
    expect(plan('?connection_limit=1').max).toBe(1)
    expect(plan('?connection_limit=2').max).toBe(2)
    expect(plan('?connection_limit=20').max).toBe(4)
    expect(plan('?connection_limit=2', '12').max).toBe(12)
    expect(plan('', '500').max).toBe(100)
    expect(plan('?connection_limit=3', '0').max).toBe(3)
    expect(plan('', 'many').max).toBe(4)
  })

  it('reads IPv6 hosts and defaults the database to postgres, as Prisma does', () => {
    expect(
      planDirectPool('postgresql://flare:pw@[::1]:5432/flare')
    ).toMatchObject({
      plan: { options: { url: 'postgresql://[::1]:5432/', hostname: '::1' } },
    })
    expect(planDirectPool('postgres://flare:pw@db.internal')).toMatchObject({
      plan: { options: { database: 'postgres' } },
    })
  })

  it('takes the names of the database and the schema as they stand, as Prisma does', () => {
    const url = 'postgresql://flare:pw@db.internal/my%20flare?schema=%20odd%20'
    expect(planDirectPool(url)).toMatchObject({
      plan: {
        options: {
          database: 'my%20flare',
          connection: { search_path: '" odd "' },
        },
      },
    })
  })
})

describe('viaDirectPool', () => {
  it('runs every query through Prisma in test runs', async () => {
    let fastRan = false
    const result = await viaDirectPool(
      async () => {
        fastRan = true
        return 'direct'
      },
      async () => 'prisma'
    )
    expect(result).toBe('prisma')
    expect(fastRan).toBe(false)
  })
})
