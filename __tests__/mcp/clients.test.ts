import { execFileSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'

import { API_SCOPE_CATALOG } from '@/lib/integrations/bearer-routes'
import { MCP_SCOPES, TOOL_NAMES, toolAllowed } from '@/lib/mcp/catalog'
import {
  AGENT_CLIENTS,
  AGENT_PRESETS,
  type AgentClient,
  type AgentSetup,
  DEFAULT_AGENT_PRESET,
  agentClient,
  agentScopeChoices,
  destinationLabel,
  handPickedScope,
  offeredPresets,
  outOfReach,
  reachableFromCloud,
  returnDestination,
  shownClientName,
} from '@/lib/mcp/clients'

const URL_ = 'https://files.example.com/api/mcp'

// Read as the general type, so a step's optional parts can be asked for.
const clients: readonly AgentClient[] = AGENT_CLIENTS
const signIn = (id: string, url = URL_): AgentSetup =>
  agentClient(id).signIn(url)
const signInSnippet = (id: string, name: string, url = URL_) => {
  const found = signIn(id, url).snippets.find(
    (candidate) => candidate.id === name
  )
  if (!found) throw new Error(`${id} has no ${name} sign-in snippet`)
  return found.code
}

/**
 * The arguments a POSIX shell hands the program a snippet runs, with the
 * program replaced by one that prints them.
 */
function shellArguments(code: string): string[] {
  const script = `
    for program in claude codex code gemini; do
      eval "$program() { for argument in \\"\\$@\\"; do printf '%s\\\\0' \\"\\$argument\\"; done; }"
    done
    ${code}
  `
  const output = execFileSync('sh', ['-c', script], {
    cwd: '/',
    // Nothing of this process's environment but the path to `sh`.
    env: { NODE_ENV: 'test', PATH: process.env.PATH ?? '' },
  })
  return output.toString('utf8').split('\0').slice(0, -1)
}

describe('signing in', () => {
  it('gives every client steps whose snippets and links exist', () => {
    for (const client of clients) {
      const { steps, snippets, links } = client.signIn(URL_)
      expect(steps.length).toBeGreaterThan(0)
      for (const step of steps) {
        if (step.snippet)
          expect(snippets.map(({ id }) => id)).toContain(step.snippet)
        if (step.link) expect(links.map(({ id }) => id)).toContain(step.link)
      }
      // The page shows a link only through the step that names it.
      for (const { id } of links)
        expect(steps.map(({ link }) => link)).toContain(id)
    }
    expect(() => signIn('claude', '')).toThrow()
    expect(() => agentClient('emacs')).toThrow('Unknown MCP client: emacs')
  })

  it('opens the install links in Cursor and VS Code', () => {
    expect(signIn('cursor').links[0].href).toMatch(
      /^cursor:\/\/anysphere\.cursor-deeplink\/mcp\/install\?name=flare&config=/
    )
    expect(signIn('vscode').links[0].href).toMatch(/^vscode:mcp\/install\?%7B/)
  })

  it('hands a shell the address as one intact argument', () => {
    const odd = "https://files.example.com/api/mcp?a=1&b=$(id)'`x`"
    expect(shellArguments(signInSnippet('claude-code', 'command'))).toEqual([
      'mcp',
      'add',
      '--transport',
      'http',
      'flare',
      URL_,
    ])
    expect(
      shellArguments(signInSnippet('claude-code', 'command', odd))
    ).toEqual(['mcp', 'add', '--transport', 'http', 'flare', odd])
    expect(shellArguments(signInSnippet('codex', 'command', odd))).toEqual([
      'mcp',
      'add',
      'flare',
      '--url',
      odd,
    ])
    expect(shellArguments(signInSnippet('codex', 'login'))).toEqual([
      'mcp',
      'login',
      'flare',
    ])
    expect(shellArguments(signInSnippet('gemini-cli', 'command', odd))).toEqual(
      ['mcp', 'add', '--transport', 'http', 'flare', odd]
    )
    const [flag, config] = shellArguments(
      signInSnippet('vscode', 'command', odd)
    )
    expect(flag).toBe('--add-mcp')
    expect(JSON.parse(config)).toEqual({
      name: 'flare',
      type: 'http',
      url: odd,
    })
  })

  it('keeps an odd address inside its string in files and links', () => {
    const odd = 'https://files.example.com/api/mcp?q="é✓"&x=\\'
    expect(
      JSON.parse(signInSnippet('cursor', 'file', odd)).mcpServers.flare.url
    ).toBe(odd)
    const cursor = new URL(signIn('cursor', odd).links[0].href)
    expect(
      JSON.parse(
        Buffer.from(cursor.searchParams.get('config')!, 'base64').toString()
      )
    ).toEqual({ url: odd })
    const vscode = signIn('vscode', odd).links[0].href
    expect(
      JSON.parse(decodeURIComponent(vscode.slice(vscode.indexOf('?') + 1))).url
    ).toBe(odd)
  })

  it('says plainly when a cloud client cannot reach the address', () => {
    const local = 'http://localhost:3000/api/mcp'
    expect(outOfReach(agentClient('claude'), local)).toBe(
      "Claude on desktop and the web connects from Anthropic's servers, so it needs a public HTTPS address. This instance's address is not one. A local client such as Claude Code works with it."
    )
    expect(outOfReach(agentClient('chatgpt'), local)).toBe(
      "ChatGPT connects from OpenAI's servers, so it needs a public HTTPS address. This instance's address is not one. A local client such as Codex works with it."
    )
    expect(outOfReach(agentClient('claude'), URL_)).toBeNull()
    expect(outOfReach(agentClient('chatgpt'), URL_)).toBeNull()
    // Clients on the person's computer reach whatever the browser reaches.
    for (const client of clients) {
      if ('vendor' in client) continue
      expect(outOfReach(client, local)).toBeNull()
      expect(outOfReach(client, 'http://192.168.1.20/api/mcp')).toBeNull()
    }
  })
})

describe('a client name on screen', () => {
  it.each([
    ['Claude Code', 'Claude Code'],
    ['  Claude\n\tCode  ', 'Claude Code'],
    ['Claude   Code', 'Claude Code'],
    // Right-to-left overrides and zero-width characters draw nothing.
    ['‮edoC edualC‬', 'edoC edualC'],
    ['Clau​de⁦ Code⁩', 'Claude Code'],
    ['<b onclick="x()">Hi</b>', '<b onclick="x()">Hi</b>'],
    ['', 'Unnamed agent'],
    [' ​\n', 'Unnamed agent'],
  ])('%j is shown as %j', (name, shown) => {
    expect(shownClientName(name)).toBe(shown)
  })
})

describe('where a sign-in returns to', () => {
  it.each([
    ['https://claude.ai/api/mcp/auth_callback', 'claude.ai', 'claude.ai'],
    ['https://chatgpt.com/connector_platform_oauth_redirect', 'chatgpt.com'],
    ['https://example.com:8443/cb', 'example.com:8443'],
    // A lookalike name (a Cyrillic "a") shows as what it is.
    ['https://cl\u0430ude.ai/cb', 'xn--clude-5ve.ai'],
    ['http://localhost:54321/callback', 'this device', 'Local app'],
    ['http://127.0.0.1:8080/', 'this device', 'Local app'],
    ['http://[::1]:9/cb', 'this device', 'Local app'],
    [
      'cursor://anysphere.cursor-mcp/oauth/callback',
      'an app on this device (cursor://)',
      'Local app (cursor://)',
    ],
    [
      'vscode://dynamicauthprovider/files.example.com/authorize',
      'an app on this device (vscode://)',
      'Local app (vscode://)',
    ],
    [
      'com.example.app:/oauth',
      'an app on this device (com.example.app://)',
      'Local app (com.example.app://)',
    ],
  ])('%s: %s', (uri, here, listed = here) => {
    const destination = returnDestination(uri)!
    expect(destinationLabel(destination, true)).toBe(here)
    expect(destinationLabel(destination, false)).toBe(listed)
  })

  it('tells a website, this device and an app apart', () => {
    expect(returnDestination('https://claude.ai/cb')).toEqual({
      kind: 'site',
      host: 'claude.ai',
    })
    expect(returnDestination('http://localhost:1/cb')).toEqual({
      kind: 'device',
    })
    expect(returnDestination('cursor://x/cb')).toEqual({
      kind: 'app',
      scheme: 'cursor://',
    })
    // A name that only starts like this computer's is a website.
    expect(returnDestination('https://localhost.example.com/cb')).toEqual({
      kind: 'site',
      host: 'localhost.example.com',
    })
    expect(returnDestination('not a url')).toBeNull()
    expect(returnDestination('')).toBeNull()
  })

  it('has no destination for an address the browser would run or show itself', () => {
    for (const uri of [
      'javascript:alert(1)',
      'JavaScript://x/%0aalert(1)',
      'data:text/html,<script>alert(1)</script>',
      'vbscript:msgbox(1)',
      'blob:https://files.example.com/1',
      'file:///etc/passwd',
      'about:blank',
    ])
      expect(returnDestination(uri), uri).toBeNull()
  })
})

describe('whether cloud clients can reach an address', () => {
  it.each([
    ['https://files.example.com/api/mcp', true],
    ['https://files.example.com:8443/api/mcp', true],
    ['https://[2001:db8::1]/api/mcp', true],
    ['http://files.example.com/api/mcp', false],
    ['https://localhost:3000/api/mcp', false],
    ['https://app.localhost/api/mcp', false],
    ['https://127.0.0.1/api/mcp', false],
    ['https://[::1]/api/mcp', false],
    ['https://10.0.0.5/api/mcp', false],
    ['https://172.16.4.1/api/mcp', false],
    ['https://172.32.4.1/api/mcp', true],
    ['https://192.168.1.20/api/mcp', false],
    ['https://169.254.10.10/api/mcp', false],
    ['https://100.101.102.103/api/mcp', false],
    ['https://100.63.0.1/api/mcp', true],
    ['https://[fd12:3456::1]/api/mcp', false],
    ['https://[fe80::1]/api/mcp', false],
    ['https://flare/api/mcp', false],
    ['https://nas.local/api/mcp', false],
    ['https://flare.internal/api/mcp', false],
    ['not a url', false],
    ['', false],
  ])('%s: %s', (url, expected) => {
    expect(reachableFromCloud(url)).toBe(expected)
  })
})

describe('permission presets', () => {
  // Invites and administration are never in a preset: ticked by hand only.
  const groupScopes = API_SCOPE_CATALOG.filter(
    ({ group, scope }) =>
      (group === 'files' || group === 'links' || group === 'account') &&
      !handPickedScope(scope)
  ).map(({ scope }) => scope)

  it('offers read only, read and upload, and everything', () => {
    expect(AGENT_PRESETS.map(({ id, label }) => [id, label])).toEqual([
      ['read', 'Read only'],
      ['upload', 'Read and upload'],
      ['all', 'Everything in my account'],
    ])
    expect(DEFAULT_AGENT_PRESET).toBe('upload')
    const [read, upload, all] = AGENT_PRESETS.map(({ scopes }) => [...scopes])
    expect(read).toEqual(['files:read', 'files:content', 'urls:read'])
    expect(upload).toEqual([...read, 'files:upload'])
    // Every Files, Short links and Account scope, in the catalog's order.
    expect(all).toEqual(groupScopes)
    expect(all.at(-1)).toBe('account:write')
  })

  it('opens 8, 13 and 29 tools to a role that allows everything', () => {
    const tools = (scopes: readonly string[], can: () => boolean) =>
      TOOL_NAMES.filter((name) => toolAllowed(name, { scopes, can })).length
    expect(
      AGENT_PRESETS.map(({ scopes }) => tools(scopes, () => true))
    ).toEqual([8, 13, 29])
    // A role that allows nothing is left with the tool that needs nothing.
    for (const { scopes } of AGENT_PRESETS)
      expect(tools(scopes, () => false)).toBe(1)
  })

  it('says that each preset can read private file contents', () => {
    for (const { description } of AGENT_PRESETS)
      expect(description).toContain('private file contents')
  })

  it('holds only scopes MCP honors, and never the marker', () => {
    for (const { scopes } of AGENT_PRESETS)
      for (const scope of scopes) {
        expect(MCP_SCOPES).toContain(scope)
        expect(scope).not.toBe('mcp')
      }
  })

  it('describes only the actions a restricted role can grant', () => {
    const restricted = offeredPresets([
      'files:read',
      'files:upload',
      'files:share',
    ])
    expect(restricted.map(({ description }) => description)).toEqual([
      'List files and metadata.',
      'Upload files. List files and metadata.',
      'Upload files. List files and metadata. Change sharing.',
    ])
    expect(offeredPresets(['files:upload'])[0].label).toBe('Upload only')
    expect(offeredPresets(['files:content'])[0].description).toBe(
      'Read private file contents.'
    )
  })

  it('offers a role only the presets it can tell apart', () => {
    expect(offeredPresets(groupScopes).map(({ id }) => id)).toEqual([
      'read',
      'upload',
      'all',
    ])
    // Without uploading, Read and upload is Read only under another name.
    const noUpload = groupScopes.filter((scope) => scope !== 'files:upload')
    expect(offeredPresets(noUpload).map(({ id }) => id)).toEqual([
      'read',
      'all',
    ])
    expect(offeredPresets(['files:upload'])).toEqual([
      expect.objectContaining({ id: 'upload', scopes: ['files:upload'] }),
    ])
    expect(offeredPresets([])).toEqual([])
  })
})

describe('what a permission picker starts on', () => {
  const available = API_SCOPE_CATALOG.map(({ scope }) => scope).filter(
    (scope) => scope !== 'mcp'
  )
  const [read, upload] = AGENT_PRESETS.map(({ scopes }) => [...scopes])
  const inOrder = (scopes: readonly string[]) =>
    available.filter((scope) => scopes.includes(scope))
  const ids = (choices: { presets: { id: string }[] }) =>
    choices.presets.map(({ id }) => id)

  it('starts a new connection on Read and upload', () => {
    const choices = agentScopeChoices(available)
    expect(choices.offered).toEqual(available)
    expect(ids(choices)).toEqual(['read', 'upload', 'all'])
    expect(choices.choice).toBe('upload')
    expect(choices.scopes).toEqual(inOrder(upload))
    // A client that asks for everything changes nothing.
    expect(agentScopeChoices(available, { ceiling: available })).toEqual(
      choices
    )
    // Neither does one that names only scopes Flare does not have.
    expect(agentScopeChoices(available, { ceiling: [] })).toEqual(choices)
  })

  it('never offers more than the client asked for', () => {
    const readOnly = agentScopeChoices(available, { ceiling: read })
    expect(readOnly.offered).toEqual(inOrder(read))
    expect(ids(readOnly)).toEqual(['read'])
    expect(readOnly.choice).toBe('read')
    expect(readOnly.scopes).toEqual(inOrder(read))

    // No preset fits inside two scopes, so both are simply ticked.
    const narrow = agentScopeChoices(available, {
      ceiling: ['files:upload', 'files:read', 'made:up'],
    })
    expect(narrow.offered).toEqual(['files:upload', 'files:read'])
    expect(narrow.presets).toEqual([])
    expect(narrow.choice).toBe('custom')
    expect(narrow.scopes).toEqual(['files:upload', 'files:read'])

    // A ceiling between two presets offers the smaller one.
    const between = agentScopeChoices(available, {
      ceiling: [...upload, 'files:delete'],
    })
    expect(ids(between)).toEqual(['read', 'upload'])
    expect(between.choice).toBe('upload')
    expect(between.offered).toContain('files:delete')
  })

  it('never ticks invites or an administration scope for the person', () => {
    const handPicked = [
      'invites:write',
      'admin:read',
      'admin:users',
      'admin:content',
      'admin:settings',
    ]
    expect(available.filter(handPickedScope)).toEqual(handPicked)
    // No preset holds one, whatever the role can use.
    for (const preset of AGENT_PRESETS)
      expect(preset.scopes.filter(handPickedScope), preset.id).toEqual([])
    for (const preset of offeredPresets(available))
      expect(preset.scopes.filter(handPickedScope), preset.id).toEqual([])
    // A client that asks for nothing else gets them offered and unticked.
    const asked = agentScopeChoices(available, { ceiling: handPicked })
    expect(asked).toEqual({
      offered: handPicked,
      presets: [],
      choice: 'custom',
      scopes: [],
    })
    // Beside other scopes, only those others start ticked.
    expect(
      agentScopeChoices(available, {
        ceiling: ['files:delete', 'admin:content', 'invites:write'],
      })
    ).toMatchObject({
      offered: ['files:delete', 'invites:write', 'admin:content'],
      choice: 'custom',
      scopes: ['files:delete'],
    })
    // An edit starts on what the connection holds, theirs included.
    expect(
      agentScopeChoices(available, { held: ['files:read', 'admin:read'] })
    ).toMatchObject({ choice: 'custom', scopes: ['files:read', 'admin:read'] })
  })

  it('never offers what the role cannot use', () => {
    const role = ['files:read', 'files:content', 'urls:read']
    const choices = agentScopeChoices(role, { ceiling: available })
    expect(choices.offered).toEqual(role)
    expect(ids(choices)).toEqual(['read'])
    expect(choices.choice).toBe('read')
    // Nothing the client asked for is something this role can use.
    expect(agentScopeChoices(role, { ceiling: ['files:delete'] })).toEqual({
      offered: [],
      presets: [],
      choice: 'custom',
      scopes: [],
    })
    expect(agentScopeChoices([])).toEqual({
      offered: [],
      presets: [],
      choice: 'custom',
      scopes: [],
    })
  })

  it('starts an edit on what the connection holds', () => {
    expect(agentScopeChoices(available, { held: read })).toMatchObject({
      choice: 'read',
      scopes: inOrder(read),
    })
    expect(
      agentScopeChoices(available, { held: [...upload].reverse() })
    ).toMatchObject({ choice: 'upload', scopes: inOrder(upload) })
    expect(
      agentScopeChoices(available, { held: ['files:read', 'files:delete'] })
    ).toMatchObject({
      choice: 'custom',
      scopes: ['files:read', 'files:delete'],
    })
    // A scope the role lost is not carried into the edit.
    expect(
      agentScopeChoices(['files:read'], { held: ['files:read', 'urls:write'] })
    ).toMatchObject({ choice: 'read', scopes: ['files:read'] })
    expect(agentScopeChoices(available, { held: [] })).toMatchObject({
      choice: 'custom',
      scopes: [],
    })
  })
})
