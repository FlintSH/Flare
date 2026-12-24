import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

test('OpenAPI timeline boundary types accept real dated and undated responses', async () => {
  const spec = JSON.parse(
    await readFile(new URL('../public/openapi.json', import.meta.url), 'utf8')
  )
  const { cases } = JSON.parse(
    await readFile(
      new URL('./fixtures/timeline-responses.json', import.meta.url),
      'utf8'
    )
  )
  const resolveRef = ({ $ref }) => {
    assert.ok($ref.startsWith('#/'), 'Timeline schemas use local references')
    return $ref
      .slice(2)
      .split('/')
      .reduce((value, key) => value[key], spec)
  }
  const response = resolveRef(
    spec.paths['/api/files/timeline'].get.responses['200'].content[
      'application/json'
    ].schema
  )
  const bucket = resolveRef(response.properties.data.properties.buckets.items)

  // Focused JSON Schema type validation: OpenAPI 3.1's `nullable` annotation
  // cannot widen `type`. This deliberately does not claim full schema validation.
  const checkType = (schema, value) => {
    const actual = value === null ? 'null' : typeof value
    const allowed = Array.isArray(schema.type) ? schema.type : [schema.type]
    assert.ok(allowed.includes(actual), `${actual} is not allowed by type`)
  }
  const observed = new Set()
  for (const fixture of cases) {
    assert.equal(fixture.body.success, true)
    assert.ok(fixture.body.data.buckets.length > 0)
    for (const value of fixture.body.data.buckets) {
      for (const name of ['from', 'to']) {
        const schema = bucket.properties[name]
        checkType(schema, value[name])
        assert.equal(schema.format, 'date-time')
        observed.add(value[name] === null ? 'null' : typeof value[name])
        if (value[name] !== null)
          assert.ok(Number.isFinite(Date.parse(value[name])))
      }
    }
  }
  assert.deepEqual([...observed].sort(), ['null', 'string'])
  for (const name of ['from', 'to']) {
    const schema = bucket.properties[name]
    assert.equal('nullable' in schema, false)
    for (const invalid of [false, 42, {}, []])
      assert.throws(() => checkType(schema, invalid), /not allowed by type/)
    assert.throws(
      () => checkType({ ...schema, type: 'string', nullable: true }, null),
      /null is not allowed by type/,
      'The previous OpenAPI 3.0 spelling must reject the real null response'
    )
  }
})

test('build check decodes each HTML entity in a link exactly once', async () => {
  const dist = await mkdtemp(resolve(tmpdir(), 'flare-docs-build-'))
  const check = () =>
    spawnSync(
      process.execPath,
      [fileURLToPath(new URL('./check-build.mjs', import.meta.url))],
      {
        encoding: 'utf8',
        env: { ...process.env, DOCS_DIST: dist, DOCS_BASE: '/' },
      }
    )
  try {
    await writeFile(resolve(dist, 'docs-versions.json'), '{}\n')
    await writeFile(resolve(dist, 'a&quot;b.html'), '<h1 id="top">A</h1>\n')
    await writeFile(resolve(dist, "it's.html"), '<h1>B</h1>\n')
    await writeFile(
      resolve(dist, 'index.html'),
      '<a href="./a&amp;quot;b.html#top">A</a> <a href="./it&#39;s.html">B</a>\n'
    )
    const decodedOnce = check()
    assert.equal(decodedOnce.status, 0, decodedOnce.stderr)
    await writeFile(
      resolve(dist, 'index.html'),
      '<a href="./a&quot;b.html">A</a>\n'
    )
    const quoted = check()
    assert.equal(quoted.status, 1)
    assert.match(quoted.stderr, /index\.html: missing \.\/a"b\.html/)
  } finally {
    await rm(dist, { recursive: true, force: true })
  }
})
