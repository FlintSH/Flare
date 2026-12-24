/**
 * The handbook's MCP pages state what the code decides: which tools exist,
 * what each needs, where each scope works, how each client is set up, and
 * what MCP covers of the HTTP API. These tests read the pages and compare
 * them to the tables the server itself reads, so the handbook cannot drift.
 *
 * A failure lists every row that is missing or wrong, written as the page
 * should have it, ready to paste.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

import { API_SCOPE_CATALOG } from '@/lib/integrations/bearer-routes'
import {
  TOOL_CATALOG,
  TOOL_NAMES,
  type ToolAnnotations,
  type ToolNeeds,
  type ToolRow,
} from '@/lib/mcp/catalog'
import { AGENT_CLIENTS } from '@/lib/mcp/clients'
import {
  API_COVERAGE,
  type Coverage,
  UNEXPOSED_REASONS,
} from '@/lib/mcp/coverage'
import {
  ACCESS_TOKEN_PREFIX,
  CLIENT_ID_PREFIX,
  REFRESH_TOKEN_PREFIX,
} from '@/lib/oauth/constants'

const page = (path: string) =>
  readFileSync(resolve(process.cwd(), 'docs/site', path), 'utf8')

const reference = page('api/mcp.md')
const guide = page('guide/agents.md')
const scopes = page('api/authentication.md')
const administration = page('admin/agents.md')

/** The address and token the handbook's examples use. */
const EXAMPLE_URL = 'https://files.example.com/api/mcp'
const EXAMPLE_TOKEN = 'flr_YOUR_TOKEN'
/** What stands for a sign-in's access token, refresh token and client ID. */
const EXAMPLE_SIGN_IN_SECRETS = [
  `${ACCESS_TOKEN_PREFIX}YOUR_ACCESS_TOKEN`,
  `${REFRESH_TOKEN_PREFIX}YOUR_REFRESH_TOKEN`,
  `${CLIENT_ID_PREFIX}YOUR_CLIENT_ID`,
]

/** How the coverage table names each reason; the page explains each once. */
const REASON_LABELS = {
  credentials: 'Never: credentials',
  'sign-in': 'Never: sign-in',
  'full-control': 'Never: full control',
  'mail-delivery': 'Never: mail delivery',
  logos: 'Never: logos and favicon',
  browser: "Not applicable: Flare's own pages",
  mcp: 'The MCP server itself',
  maintenance: 'Never: maintenance',
} as const

const code = (value: string) => '`' + value + '`'
const codes = (values: readonly string[], none: string) =>
  values.length ? values.map(code).join(', ') : none
const markdownRow = (cells: readonly string[]) => `| ${cells.join(' | ')} |`

/**
 * The body rows of a section's tables: from the heading with this text to the
 * next heading of the same level or above. Without `all`, only the first
 * table, which is the one the heading introduces. Cells are trimmed, so the
 * padding a formatter adds does not matter.
 */
function tableRows(
  markdown: string,
  heading: string,
  { all = false } = {}
): string[][] {
  const lines = markdown.split('\n')
  const start = lines.findIndex(
    (line) => /^#{2,4} /.test(line) && line.replace(/^#+ /, '') === heading
  )
  if (start < 0) throw new Error(`The page has no "${heading}" heading.`)
  const level = lines[start].indexOf(' ')
  const rows: string[][] = []
  let inTable = false
  for (const line of lines.slice(start + 1)) {
    const next = /^(#{1,6}) /.exec(line)
    if (next && next[1].length <= level) break
    if (!line.startsWith('|')) {
      if (inTable && !all) break
      inTable = false
      continue
    }
    const cells = line
      .slice(1, line.lastIndexOf('|'))
      .split('|')
      .map((cell) => cell.trim())
    // A table's first two lines are its header and the rule under it.
    if (!inTable) inTable = true
    else if (!cells.every((cell) => /^:?-+:?$/.test(cell))) rows.push(cells)
  }
  return rows
}

/** The `code` values a cell names. */
const named = (cell = '') =>
  [...cell.matchAll(/`([^`]+)`/g)].map(([, value]) => value)

const sameSet = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && [...a].sort().join('\n') === [...b].sort().join('\n')

/**
 * The four annotations as the reference writes them: what the call does to
 * data, then the hints that are on.
 */
function annotationText({
  readOnly,
  destructive,
  idempotent,
  openWorld,
}: ToolAnnotations): string {
  return [
    readOnly ? 'Read-only' : destructive ? 'Destructive' : 'Writes',
    ...(idempotent ? ['idempotent'] : []),
    ...(openWorld ? ['open world'] : []),
  ].join(', ')
}

describe('the MCP reference (docs/site/api/mcp.md)', () => {
  it('lists every tool with its title and annotations, and no tool that does not exist', () => {
    const rows = tableRows(reference, 'Tools')
    const problems: string[] = []
    for (const name of TOOL_NAMES) {
      const { title, annotations }: ToolRow = TOOL_CATALOG[name]
      const row = rows.find(([tool]) => tool === code(name))
      if (
        !row ||
        row[1] !== title ||
        row[2] !== annotationText(annotations) ||
        !row[3]
      )
        problems.push(
          markdownRow([
            code(name),
            title,
            annotationText(annotations),
            row?.[3] || '(what it does)',
          ])
        )
    }
    for (const [tool] of rows)
      if (!TOOL_NAMES.some((name) => code(name) === tool))
        problems.push(`${tool} is listed but is not a tool.`)
    expect(problems).toEqual([])
    // The table is in the order clients list the tools.
    expect(rows.map(([tool]) => tool)).toEqual(TOOL_NAMES.map(code))
  })

  it('states the scopes and role permissions every tool needs', () => {
    const rows = tableRows(reference, 'Authorization matrix')
    const problems: string[] = []
    for (const name of TOOL_NAMES) {
      const needs: ToolNeeds = TOOL_CATALOG[name]
      const row = rows.find(([tool]) => tool === code(name))
      // Every permission named before "one of" is needed; the ones after it
      // are alternatives, of which the role must hold at least one.
      const [every = '', ...rest] = (row?.[2] ?? '').split(/\bone of\b/i)
      const alternatives = rest.join(' ')
      if (
        !row ||
        rest.length > 1 ||
        !sameSet(named(row[1]), needs.scopes) ||
        !sameSet(named(every), needs.permissions) ||
        !sameSet(named(alternatives), needs.anyPermission ?? [])
      )
        problems.push(
          markdownRow([
            code(name),
            codes(needs.scopes, 'Any'),
            [
              ...(needs.permissions.length || !needs.anyPermission?.length
                ? [codes(needs.permissions, 'None')]
                : []),
              ...(needs.anyPermission?.length
                ? [`one of ${codes(needs.anyPermission, '')}`]
                : []),
            ]
              .join(', and ')
              .replace(/^one/, 'One'),
          ])
        )
    }
    expect(rows).toHaveLength(TOOL_NAMES.length)
    expect(problems).toEqual([])
  })

  it('lists every tool that takes `account`, with what moderator mode needs', () => {
    const rows = tableRows(reference, 'Moderator mode')
    const problems: string[] = []
    const moderated = TOOL_NAMES.filter(
      (name) => (TOOL_CATALOG[name] as ToolRow).moderation
    )
    for (const name of moderated) {
      const needs = (TOOL_CATALOG[name] as ToolRow).moderation!
      const row = rows.find(([tool]) => tool === code(name))
      if (
        !row ||
        !row[1] ||
        !sameSet(named(row[2]), needs.scopes) ||
        !sameSet(named(row[3]), needs.permissions)
      )
        problems.push(
          markdownRow([
            code(name),
            row?.[1] || '(what it does with `account`)',
            codes(needs.scopes, 'None'),
            codes(needs.permissions, 'None'),
          ])
        )
    }
    for (const [tool] of rows)
      if (!moderated.some((name) => code(name) === tool))
        problems.push(`${tool} is listed but takes no \`account\`.`)
    expect(problems).toEqual([])
  })

  it('documents every effect an argument can have, with what it needs', () => {
    const rows = tableRows(reference, 'Arguments that need more')
    const problems: string[] = []
    let effects = 0
    for (const name of TOOL_NAMES) {
      const row: ToolRow = TOOL_CATALOG[name]
      for (const [effect, needs] of Object.entries(row.effects ?? {})) {
        effects++
        const found = rows.find(
          (cells) => cells[0] === code(name) && cells[1] === code(effect)
        )
        if (
          !found ||
          !found[2] ||
          !sameSet(named(found[3]), needs.scopes) ||
          !sameSet(named(found[4]), needs.permissions)
        )
          problems.push(
            markdownRow([
              code(name),
              code(effect),
              found?.[2] || '(when it applies)',
              codes(needs.scopes, 'None'),
              codes(needs.permissions, 'None'),
            ])
          )
      }
    }
    expect(rows).toHaveLength(effects)
    expect(problems).toEqual([])
  })

  describe('the coverage table', () => {
    // Every table in the section; the first explains the markers, so only
    // rows that name a route count.
    const rows = tableRows(reference, 'What MCP covers of the HTTP API', {
      all: true,
    }).filter(([route]) => route.startsWith('`/api/'))

    /**
     * What the third cell of a route's row says. Null for a preflight: those
     * carry no data, and the page says so once for all of them.
     */
    function covered(coverage: Coverage): string | null {
      if ('tools' in coverage) return codes(coverage.tools, '')
      if (coverage.reason === 'preflight') return null
      return REASON_LABELS[coverage.reason]
    }

    it('gives every reason a route has no tool, in the words the code uses', () => {
      for (const [reason, sentence] of Object.entries(UNEXPOSED_REASONS)) {
        expect(reference, reason).toContain(sentence)
        if (reason in REASON_LABELS)
          expect(reference, reason).toContain(
            REASON_LABELS[reason as keyof typeof REASON_LABELS]
          )
      }
    })

    it('has a row for every route and method, with its tools or its reason', () => {
      const problems: string[] = []
      for (const [path, methods] of Object.entries(API_COVERAGE))
        for (const [method, coverage] of Object.entries(methods)) {
          const expected = covered(coverage)
          if (expected === null) continue
          const row = rows.find(
            (cells) =>
              cells[0] === code(path) &&
              cells[1].split(',').some((entry) => entry.trim() === method)
          )
          const matches =
            row &&
            ('tools' in coverage
              ? sameSet(named(row[2]), coverage.tools)
              : row[2] === expected) &&
            (row[3] ?? '') === (coverage.note ?? '')
          if (!matches)
            problems.push(
              markdownRow([code(path), method, expected, coverage.note ?? ''])
            )
        }
      expect(problems).toEqual([])
    })

    it('lists no route or method the API does not have', () => {
      const extra: string[] = []
      for (const [route, methods] of rows)
        for (const method of methods.split(',').map((entry) => entry.trim())) {
          const path = named(route)[0]
          if (!API_COVERAGE[path]?.[method as 'GET'])
            extra.push(`${method} ${path}`)
        }
      expect(extra).toEqual([])
    })
  })
})

describe('the scope reference (docs/site/api/authentication.md)', () => {
  const WORKS_WITH = {
    'api,mcp': 'REST API and MCP',
    api: 'REST API',
    mcp: 'MCP',
  } as const

  it('lists every scope with its name in the token form and where it works', () => {
    const rows = tableRows(scopes, 'Scope reference')
    const problems: string[] = []
    for (const { scope, label, surfaces } of API_SCOPE_CATALOG) {
      const worksWith =
        WORKS_WITH[[...surfaces].sort().join(',') as keyof typeof WORKS_WITH]
      const row = rows.find(([cell]) => cell === code(scope))
      if (!row || row[1] !== label || row[2] !== worksWith || !row[3])
        problems.push(
          markdownRow([
            code(scope),
            label,
            worksWith,
            row?.[3] || '(what it allows)',
          ])
        )
    }
    expect(rows).toHaveLength(API_SCOPE_CATALOG.length)
    expect(problems).toEqual([])
  })
})

describe('the agents guide (docs/site/guide/agents.md)', () => {
  /** A client's own section: from its heading to the next heading. */
  function section(label: string): string | undefined {
    const lines = guide.split('\n')
    const start = lines.findIndex((line) =>
      new RegExp(`^### ${label}( clients)?$`).test(line)
    )
    if (start < 0) return undefined
    const end = lines.findIndex(
      (line, index) => index > start && /^#{1,4} /.test(line)
    )
    return lines.slice(start, end < 0 ? undefined : end).join('\n')
  }

  it('has a section for every client the dialog offers, with the snippets its sign-in steps show', () => {
    const missing: string[] = []
    for (const client of AGENT_CLIENTS) {
      const text = section(client.label)
      if (text === undefined) {
        missing.push(`A "### ${client.label}" section`)
        continue
      }
      for (const snippet of client.signIn(EXAMPLE_URL).snippets)
        if (!text.includes(snippet.code))
          missing.push(
            `${client.label}, signing in, ${snippet.title}:\n${snippet.code}`
          )
    }
    expect(missing).toEqual([])
  })

  it('shows, for every client that can take a token, exactly what Use a token instead shows', () => {
    const missing: string[] = []
    for (const client of AGENT_CLIENTS) {
      if (client.method !== 'token') continue
      const text = section(client.label) ?? ''
      for (const snippet of client.setup(EXAMPLE_URL, EXAMPLE_TOKEN).snippets)
        if (!text.includes(snippet.code))
          missing.push(
            `${client.label}, with a token, ${snippet.title}:\n${snippet.code}`
          )
    }
    expect(missing).toEqual([])
  })

  it('names every one-click install button and prints none of the links', () => {
    for (const client of AGENT_CLIENTS) {
      const links = [
        ...client.signIn(EXAMPLE_URL).links,
        // The link of a token setup carries the token.
        ...(client.method === 'token'
          ? client.setup(EXAMPLE_URL, EXAMPLE_TOKEN).links
          : []),
      ]
      for (const link of links) {
        expect(guide).not.toContain(link.href)
        // The button is named, so readers know what to look for.
        expect(guide).toContain(link.label)
      }
    }
  })
})

describe('placeholders', () => {
  it('uses the example address and token, never a real credential', () => {
    const allowed = [EXAMPLE_TOKEN, ...EXAMPLE_SIGN_IN_SECRETS]
    for (const [name, text] of Object.entries({
      reference,
      guide,
      scopes,
      administration,
    })) {
      // Named tokens, and the access tokens, refresh tokens and client IDs
      // of a sign-in.
      const secrets = text.match(/fl[racf]_[A-Za-z0-9_-]+/g) ?? []
      expect(
        secrets.filter((secret) => !allowed.includes(secret)),
        name
      ).toEqual([])
    }
  })
})
