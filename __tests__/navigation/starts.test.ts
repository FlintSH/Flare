import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { canCreateRole } from '@/components/roles/role-editor'

import { type Place, placesFor } from '@/lib/navigation/places'
import {
  type Listed,
  listPlaces,
  matchStarts,
  startHref,
  startsFor,
} from '@/lib/navigation/starts'
import type { Permission } from '@/lib/permissions/catalog'

type Role = { position: number }
const user = (...permissions: Permission[]) => ({
  id: 'u',
  permissions,
  roles: [] as Role[],
})
const everything = user('administrator')
const features = { agents: true }
const starts = (subject: ReturnType<typeof user>, on = features) =>
  startsFor(subject, placesFor(subject, on), on)
const ids = (list: { id: string }[]) => list.map(({ id }) => id)
const all = starts(everything)
const found = (words: string, list = all) =>
  matchStarts(list, words).map(({ start }) => start.id)
/** The list as Find shows it: places by id, starts as `+id`. */
const shown = (
  words: string,
  subject = everything
): { goTo: string[]; settings: string[] } => {
  const name = (listed: Listed) =>
    listed.start ? `+${listed.start.id}` : listed.place.id
  const { goTo, settings } = listPlaces(
    placesFor(subject, features),
    starts(subject),
    words
  )
  return { goTo: goTo.map(name), settings: settings.map(name) }
}

describe('startsFor', () => {
  // The least each start needs: its page, and making the thing.
  const needs: [string, Permission[]][] = [
    ['upload', ['files.upload']],
    ['paste', ['files.upload', 'pastes.create']],
    ['shorten', ['links.read', 'links.create']],
    ['new-folder', ['files.read', 'folders.manage']],
    ['new-tag', ['files.read', 'tags.manage']],
    ['new-token', ['tokens.manage']],
    ['connect-tool', ['files.upload', 'tokens.manage']],
    ['connect-agent', ['tokens.manage']],
    ['new-profile', ['uploadProfiles.manage']],
    ['new-webhook', ['webhooks.manage']],
    ['invite', ['invites.create']],
    ['new-user', ['users.read', 'users.create']],
    ['theme', ['appearance.personal']],
  ]

  // An administrator of an instance with everything on can start them all.
  it('covers every start', () => {
    expect([...needs.map(([id]) => id), 'new-role'].sort()).toEqual(
      ids(all).sort()
    )
  })

  it.each(needs)('offers %s with exactly what it needs', (id, permissions) => {
    expect(ids(starts(user(...permissions)))).toContain(id)
    for (const missing of permissions)
      expect(
        ids(starts(user(...permissions.filter((held) => held !== missing)))),
        `without ${missing}`
      ).not.toContain(id)
  })

  it('offers a role with no permissions nothing to start', () => {
    expect(starts(user())).toEqual([])
  })

  it('offers a new role by the rule the Roles page creates one with', () => {
    const ranked = (position: number, ...permissions: Permission[]) => ({
      ...user(...permissions),
      roles: [{ position }],
    })
    const subjects = [
      everything,
      ranked(5, 'roles.manage'),
      // A new role has to rank below one of theirs, and none can.
      ranked(1, 'roles.manage'),
      user('roles.manage'),
      ranked(5),
    ]
    expect(
      subjects.map((subject) => ids(starts(subject)).includes('new-role'))
    ).toEqual(subjects.map((subject) => canCreateRole(subject)))
    expect(subjects.map((subject) => canCreateRole(subject))).toEqual([
      true,
      true,
      false,
      false,
      false,
    ])
  })

  it('starts nothing in a place the instance has switched off', () => {
    const places = placesFor(everything, features).map((place): Place =>
      place.id === 'connections'
        ? { ...place, off: 'Settings › Access' }
        : place
    )
    const offered = ids(startsFor(everything, places, features))
    expect(offered).not.toContain('new-token')
    expect(offered).toContain('new-webhook')
  })

  it('offers no agent to connect while the instance has agents switched off', () => {
    const offered = ids(starts(everything, { agents: false }))
    expect(offered).not.toContain('connect-agent')
    // The rest of the Connections list is still there to start.
    expect(offered).toEqual(
      expect.arrayContaining(['new-token', 'connect-tool'])
    )
  })

  it('names what Connections and Webhooks start as their cards do', () => {
    const titles = Object.fromEntries(all.map(({ id, title }) => [id, title]))
    expect(titles).toMatchObject({
      'new-token': 'New API token',
      'connect-tool': 'Connect a screenshot tool',
      'connect-agent': 'Connect an AI agent',
      'new-webhook': 'New webhook',
    })
    expect(
      all
        .filter(({ id }) => /^(new-token|connect-)/.test(id))
        .map(({ place }) => place)
    ).toEqual(['connections', 'connections', 'connections'])
  })

  it('goes to the page that owns each form, asking for it', () => {
    expect(
      Object.fromEntries(all.map(({ id, href, where }) => [id, [href, where]]))
    ).toEqual({
      upload: ['/dashboard/upload', undefined],
      paste: ['/dashboard/paste', undefined],
      shorten: ['/dashboard/urls', undefined],
      'new-folder': ['/dashboard?new=folder', 'Files'],
      // Opened in place, over whatever page this is.
      'new-tag': ['/dashboard', 'Files › Tags'],
      'new-token': [
        '/dashboard/profile?section=integrations&new=token#connections',
        'Profile › Integrations',
      ],
      'connect-tool': [
        '/dashboard/profile?section=integrations&new=tool#connections',
        'Profile › Integrations',
      ],
      'connect-agent': [
        '/dashboard/profile?section=integrations&new=agent#connections',
        'Profile › Integrations',
      ],
      'new-profile': [
        '/dashboard/profile?section=uploads&new=profile#upload-profiles',
        'Profile › Uploads',
      ],
      'new-webhook': [
        '/dashboard/profile?section=integrations&new=webhook#webhooks',
        'Profile › Integrations',
      ],
      invite: ['/dashboard/users?tab=invites&new=invite', 'Users › Invites'],
      'new-user': ['/dashboard/users?new=user', 'Users'],
      'new-role': ['/dashboard/roles?new=role', 'Roles'],
      theme: [undefined, undefined],
    })
  })

  it('invites from Profile for people who can’t open Users › Invites', () => {
    const invite = starts(user('invites.create')).find(
      ({ id }) => id === 'invite'
    )
    expect(invite).toMatchObject({
      href: '/dashboard/profile?section=invites&new=invite',
      where: 'Profile › Invites',
    })
    // Reviewing invites isn't making one.
    expect(ids(starts(user('users.read', 'invites.manage')))).not.toContain(
      'invite'
    )
  })
})

describe('matchStarts', () => {
  it.each([
    ['new token', ['new-token']],
    ['new api token', ['new-token']],
    ['create api key', ['new-token']],
    ['generate a new access token', ['new-token']],
    ['add webhook', ['new-webhook']],
    ['add a webhook', ['new-webhook']],
    ['make folder', ['new-folder']],
    ['new folders', ['new-folder']],
    ['create tag', ['new-tag']],
    ['add label', ['new-tag']],
    ['invite', ['invite']],
    ['invite someone', ['invite']],
    ['create invite link', ['invite']],
    ['add user', ['new-user']],
    ['create account', ['new-user']],
    ['new role', ['new-role']],
    ['set up', ['connect-tool', 'connect-agent']],
    ['set up sharex', ['connect-tool']],
    ['connect a screenshot tool', ['connect-tool']],
    ['connect an ai agent', ['connect-agent']],
    ['connect claude', ['connect-agent']],
    ['set up mcp', ['connect-agent']],
    // The card's own button starts any of the three.
    ['new connection', ['new-token', 'connect-tool', 'connect-agent']],
    ['new upload profile', ['new-profile']],
    ['create preset', ['new-profile']],
    ['new paste', ['paste']],
    ['upload files', ['upload']],
    ['new link', ['shorten']],
    ['shorten a link', ['shorten']],
    ['switch to dark theme', ['theme']],
    ['switch to light', ['theme']],
    ['switch to', ['theme']],
    ['switch t', ['theme']],
  ])('“%s” asks for %j', (words, expected) => {
    const matches = matchStarts(all, words)
    expect(matches.map(({ start }) => start.id)).toEqual(expected)
    expect(matches.every(({ asked }) => asked)).toBe(true)
  })

  it.each([
    ['sharex', ['connect-tool']],
    ['screenshot tool', ['connect-tool']],
    ['token', ['new-token']],
    ['api token', ['new-token']],
    ['api keys', ['new-token']],
    ['agent', ['connect-agent']],
    ['ai agents', ['connect-agent']],
    ['connections', ['new-token', 'connect-tool', 'connect-agent']],
    ['webhook', ['new-webhook']],
    ['preset', ['new-profile']],
    ['role', ['new-role']],
    // What the Theme place answered to before it left Profile.
    ['theme', ['theme']],
    ['dark mode', ['theme']],
    ['light mode', ['theme']],
    ['appearance', ['theme']],
    ['colors', ['theme']],
  ])('“%s” names %j without asking for it', (words, expected) => {
    const matches = matchStarts(all, words)
    expect(matches.map(({ start }) => start.id)).toEqual(expected)
    expect(matches.some(({ asked }) => asked)).toBe(false)
  })

  it('“connect” asks for a tool or an agent, and only names a token’s list', () => {
    expect(
      matchStarts(all, 'connect').map(({ start, asked }) => [start.id, asked])
    ).toEqual([
      ['connect-tool', true],
      ['connect-agent', true],
      ['new-token', false],
    ])
  })

  it('lists everything a verb can start, the ones named by it first', () => {
    const makes = ids(all).filter((id) => id !== 'theme')
    expect(found('create')).toEqual(makes)
    expect(found('add')).toEqual(makes)
    expect(found('make')).toEqual(makes)
    expect(found('new')).toEqual([
      'paste',
      'new-folder',
      'new-tag',
      'new-token',
      'new-profile',
      'new-webhook',
      'new-user',
      'new-role',
      'upload',
      'shorten',
      'connect-tool',
      'connect-agent',
      'invite',
    ])
  })

  it('narrows as the thing is typed', () => {
    // A paste is text, and a screenshot tool a tool.
    expect(found('new t')).toEqual([
      'new-tag',
      'paste',
      'new-token',
      'connect-tool',
    ])
    expect(found('new to')).toEqual(['new-token', 'connect-tool'])
    expect(found('new tok')).toEqual(['new-token'])
    // Words between the two don't narrow anything yet.
    expect(found('create a')).toEqual(found('create'))
    expect(found('create a new')).toEqual(found('create'))
    expect(found('create a new w')).toEqual(['new-webhook'])
  })

  it.each(['', 'n', 'ne', 't', 's', 'report', 'invoice 2026', 'new car'])(
    'starts nothing for “%s”',
    (words) => {
      expect(found(words)).toEqual([])
    }
  )

  it('ignores case and accents', () => {
    expect(found('  NÉW   Token ')).toEqual(['new-token'])
  })
})

describe('listPlaces', () => {
  it('puts a start that was asked for under Go to', () => {
    expect(shown('new token')).toEqual({ goTo: ['+new-token'], settings: [] })
    expect(shown('create api key').goTo).toEqual(['+new-token'])
    expect(shown('invite')).toEqual({
      goTo: ['+invite'],
      settings: ['invites', 'invite-rules'],
    })
  })

  it.each([
    ['set up Flameshot', 'Connect Flameshot', 'flameshot'],
    ['connect sharex', 'Connect ShareX', 'sharex'],
    ['install itake', 'Connect iTake', 'itake'],
    ['spectacle', 'Connect Spectacle', 'spectacle'],
    ['bash script', 'Connect a Bash script', 'bash'],
    ['connect a tool', 'Connect a screenshot tool', 'tool'],
  ])('opens the tool requested by “%s”', (query, title, intent) => {
    const row = matchStarts(all, query).find(
      ({ start }) => start.id === 'connect-tool'
    )
    expect(row?.start).toMatchObject({
      title,
      href: `/dashboard/profile?section=integrations&new=${intent}#connections`,
    })
    expect(matchStarts(starts(user('tokens.manage')), query)).toEqual([])
  })

  it('keeps a place first when the words only name the thing', () => {
    expect(shown('token')).toEqual({
      goTo: [],
      settings: ['connections', '+new-token'],
    })
    expect(shown('api token')).toEqual({
      goTo: [],
      settings: ['connections', '+new-token'],
    })
    expect(shown('sharex')).toEqual({
      goTo: [],
      settings: ['connections', '+connect-tool'],
    })
    // The instance's own switch for agents answers to the word too.
    expect(shown('agent')).toEqual({
      goTo: [],
      settings: ['connections', '+connect-agent', 'mcp'],
    })
    expect(shown('webhook')).toEqual({
      goTo: [],
      settings: ['webhooks', '+new-webhook'],
    })
    expect(shown('user').goTo).toEqual(['users', '+new-user'])
    expect(shown('role').goTo).toEqual(['roles', '+new-role'])
    expect(shown('folder').goTo).toEqual(['files', '+new-folder'])
  })

  it('lists Connections once, with everything it can start', () => {
    expect(shown('connections')).toEqual({
      goTo: [],
      settings: [
        'connections',
        '+new-token',
        '+connect-tool',
        '+connect-agent',
      ],
    })
    expect(shown('new connection')).toEqual({
      goTo: ['+new-token', '+connect-tool', '+connect-agent'],
      settings: [],
    })
    // Uploading with a tool needs uploads; agents need the instance's switch.
    const tokensOnly = user('tokens.manage')
    const { goTo, settings } = listPlaces(
      placesFor(tokensOnly, { agents: false }),
      starts(tokensOnly, { agents: false }),
      'connections'
    )
    expect([
      goTo,
      settings.map((row) => row.start?.id ?? row.place?.id),
    ]).toEqual([[], ['connections', 'new-token']])
  })

  it('answers “profile” with the page, then upload profiles', () => {
    expect(shown('profile')).toEqual({
      goTo: ['profile'],
      settings: ['upload-profiles', '+new-profile'],
    })
  })

  it('lists a page once, not again as the start that only opens it', () => {
    expect(shown('paste').goTo).toEqual(['paste'])
    expect(shown('upload').goTo).not.toContain('+upload')
    expect(shown('shorten').goTo).toEqual(['links'])
    expect(shown('new paste').goTo).toEqual(['+paste'])
  })

  it('lists a start whose place isn’t shown after the pages', () => {
    expect(shown('theme')).toEqual({
      goTo: ['+theme'],
      settings: ['appearance'],
    })
  })

  it('leaves ordinary words to files and places', () => {
    for (const words of ['settings', 'storage', 'email', 'audit', 'report'])
      expect(
        [...shown(words).goTo, ...shown(words).settings].filter((row) =>
          row.startsWith('+')
        ),
        words
      ).toEqual([])
  })

  it('shows a member only what they may start', () => {
    const member = user('files.read', 'files.upload', 'profile.update')
    expect(shown('new', member).goTo).toEqual(['+upload'])
    expect(shown('new token', member)).toEqual({ goTo: [], settings: [] })
    expect(shown('add user', member)).toEqual({ goTo: [], settings: [] })
  })
})

describe('startHref', () => {
  const start = (id: string) => all.find((candidate) => candidate.id === id)!

  it('makes a folder where Files is showing', () => {
    expect(
      startHref(start('new-folder'), {
        pathname: '/dashboard',
        search: 'folder=f1&tag=t1',
      })
    ).toBe('/dashboard?folder=f1&tag=t1&new=folder')
    expect(
      startHref(start('new-folder'), { pathname: '/dashboard', search: '' })
    ).toBe('/dashboard?new=folder')
  })

  it('goes to the owning page from anywhere else', () => {
    expect(
      startHref(start('new-folder'), {
        pathname: '/dashboard/urls',
        search: 'q=1',
      })
    ).toBe('/dashboard?new=folder')
    // Another section of Profile is not where tokens are.
    expect(
      startHref(start('new-token'), {
        pathname: '/dashboard/profile',
        search: 'section=account',
      })
    ).toBe('/dashboard/profile?section=integrations&new=token#connections')
  })
})

describe('every start opens a form', () => {
  // Each form Find asks for is one some page listens for.
  const sources: string[] = []
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name)
      if (statSync(path).isDirectory()) walk(path)
      else if (path.endsWith('.tsx')) sources.push(readFileSync(path, 'utf8'))
    }
  }
  walk(join(__dirname, '../../components'))
  walk(join(__dirname, '../../app'))
  const source = sources.join('\n')

  it.each([
    ...all.flatMap(({ id, href }) => {
      const intent = href && new URL(href, 'http://flare.test').searchParams
      const kind = intent ? intent.get('new') : null
      return kind ? [[id, kind]] : []
    }),
    // A place that is one row of a list opens that row's form.
    ...placesFor(everything, features).flatMap(({ id, intent }) =>
      intent ? [[id, intent]] : []
    ),
  ])('%s → ?new=%s', (_id, kind) => {
    expect(
      new RegExp(`useNewIntent\\(\\s*\\[?'${kind}'`).test(source),
      `no page calls useNewIntent('${kind}', …)`
    ).toBe(true)
  })

  it('new-tag → the tag manager opens on its form', () => {
    expect(all.find(({ id }) => id === 'new-tag')?.opens).toBe('tags')
    // FindHost asks for it with `startNew`.
    expect(
      /\bstartNew\b/.test(
        readFileSync(
          join(__dirname, '../../components/tags/tag-manager.tsx'),
          'utf8'
        )
      ),
      'TagManager has no startNew prop'
    ).toBe(true)
  })
})
