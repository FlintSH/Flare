import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { canOpen, canSeeInvites } from '@/components/dashboard/navigation'

import { ALL_PLACES, matchPlaces, placesFor } from '@/lib/navigation/places'
import type { Permission } from '@/lib/permissions/catalog'
import {
  PROFILE_SECTIONS,
  SETTINGS_SECTIONS,
} from '@/lib/preferences/navigation'

const user = (...permissions: Permission[]) => ({ id: 'u', permissions })
const member = user(
  'files.read',
  'files.upload',
  'files.share',
  'pastes.create',
  'links.read',
  'links.create',
  'tokens.manage',
  'profile.update'
)
const admin = user(
  ...member.permissions,
  'settings.read',
  'settings.security',
  'users.read'
)
const everything = user('administrator')
const ids = (places: { id: string }[]) => places.map((place) => place.id)

describe('placesFor', () => {
  it('offers only what the role can open', () => {
    const places = ids(placesFor(member, { agents: true }))
    expect(places).toContain('connections')
    expect(places).not.toContain('settings')
    expect(places).not.toContain('users')
    expect(places).not.toContain('webhooks')
  })

  it('hides a feature the instance switched off from people who can’t switch it on', () => {
    expect(ids(placesFor(member, { agents: false }))).not.toContain('agents')
  })

  it('points administrators at the switch for a feature that is off', () => {
    const agents = placesFor(admin, { agents: false }).find(
      ({ id }) => id === 'agents'
    )
    expect(agents).toMatchObject({
      off: 'Settings › Access',
      href: '/dashboard/settings?section=access#mcp-server',
    })
  })

  it('sends whoever can open Users › Invites there, others to their own', () => {
    expect(ids(placesFor(user('invites.create'), { agents: true }))).toEqual(
      expect.arrayContaining(['my-invites'])
    )
    const manager = ids(
      placesFor(user('users.read', 'invites.create', 'invites.manage'), {
        agents: true,
      })
    )
    expect(manager).toContain('invites')
    expect(manager).not.toContain('my-invites')
    // Managing every invite without the Users page still leaves Profile.
    const withoutUsers = ids(
      placesFor(user('invites.create', 'invites.manage'), { agents: true })
    )
    expect(withoutUsers).toContain('my-invites')
    expect(withoutUsers).not.toContain('invites')
  })

  it('splits invites between Users and Profile by the rule the Profile page uses', () => {
    const held: Permission[] = [
      'users.read',
      'invites.create',
      'invites.manage',
    ]
    for (let mask = 0; mask < 2 ** held.length; mask++) {
      const subject = user(...held.filter((_, bit) => mask & (2 ** bit)))
      const places = ids(placesFor(subject, { agents: true }))
      const inUsers =
        canOpen(subject, '/dashboard/users') && canSeeInvites(subject)
      expect(places.includes('invites'), subject.permissions.join()).toBe(
        inUsers
      )
      expect(places.includes('my-invites'), subject.permissions.join()).toBe(
        subject.permissions.includes('invites.create') && !inUsers
      )
    }
  })

  it('lists API tokens, screenshot tools and agents as one place, Connections', () => {
    const places = placesFor(everything, { agents: true })
    expect(
      places.filter(({ href }) => href.endsWith('#connections'))
    ).toMatchObject([{ id: 'connections', title: 'Connections' }])
    // Agents switched off are a switch to find, not part of the list.
    expect(
      placesFor(everything, { agents: false })
        .filter(({ id }) => ['connections', 'agents'].includes(id))
        .map(({ id, title, off }) => [id, title, off])
    ).toEqual([
      ['connections', 'Connections', undefined],
      ['agents', 'AI agents', 'Settings › Access'],
    ])
  })

  it('has no place for the theme, which the account menu and a row of Find switch', () => {
    expect(ids(placesFor(everything, { agents: true }))).not.toContain('theme')
  })
})

describe('matchPlaces', () => {
  const places = placesFor(admin, { agents: true })
  const all = placesFor(everything, { agents: true })

  it('finds settings by the words people use', () => {
    expect(ids(matchPlaces(places, 'sharex'))).toEqual(['connections'])
    expect(ids(matchPlaces(places, '2fa'))).toEqual(['sign-in-security'])
    expect(ids(matchPlaces(places, 'vanity'))).toEqual(['vanity-url'])
  })

  it('ranks a title that starts with the words first', () => {
    expect(ids(matchPlaces(places, 'set'))[0]).toBe('settings')
  })

  it('ignores case and accents', () => {
    expect(ids(matchPlaces(places, 'ÉMAIL'))).toContain('email')
  })

  it('answers “profile” with the page and upload profiles, not the page’s cards', () => {
    expect(ids(matchPlaces(all, 'profile'))).toEqual([
      'profile',
      'upload-profiles',
    ])
    expect(ids(matchPlaces(all, 'profiles'))).toEqual(['upload-profiles'])
    expect(ids(matchPlaces(all, 'upload profile'))).toEqual(['upload-profiles'])
    expect(ids(matchPlaces(all, 'preset'))).toEqual(['upload-profiles'])
  })

  it('finds a page by its name without listing every setting on it', () => {
    expect(ids(matchPlaces(all, 'users'))).toEqual(['users'])
    expect(ids(matchPlaces(all, 'settings'))).toEqual([
      'settings',
      'upload-defaults',
    ])
  })

  it('lists a section’s cards by the section’s name, after closer matches', () => {
    expect(ids(matchPlaces(all, 'security'))).toEqual([
      'sign-in-security',
      'password',
      'sessions',
      'login-history',
    ])
    expect(ids(matchPlaces(all, 'integrations'))).toEqual([
      'connections',
      'webhooks',
    ])
  })

  it.each([
    'connections',
    'api token',
    'api tokens',
    'api key',
    'sharex',
    'screenshot',
    'screenshot tools',
    'agent',
    'ai agents',
    'claude',
  ])('answers “%s” with Connections, by that name', (words) => {
    expect(matchPlaces(all, words)[0]).toMatchObject({
      id: 'connections',
      title: 'Connections',
      where: 'Profile › Integrations',
      href: '/dashboard/profile?section=integrations#connections',
    })
    expect(
      matchPlaces(all, words).filter(({ href }) =>
        href.endsWith('#connections')
      )
    ).toHaveLength(1)
  })

  it('keeps webhooks their own place', () => {
    expect(ids(matchPlaces(all, 'webhook'))).toEqual(['webhooks'])
  })

  it('finds Connections only by what the person can connect there', () => {
    // A screenshot tool uploads, and agents are the instance's to switch on.
    const tokensOnly = placesFor(user('tokens.manage'), { agents: false })
    expect(ids(matchPlaces(tokensOnly, 'token'))).toEqual(['connections'])
    for (const words of ['sharex', 'screenshot', 'agent', 'claude', 'mcp'])
      expect(ids(matchPlaces(tokensOnly, words)), words).toEqual([])
    expect(
      ids(
        matchPlaces(placesFor(user('tokens.manage'), { agents: true }), 'mcp')
      )
    ).toEqual(['connections'])
  })

  it('answers “password” with the Password card', () => {
    for (const words of ['password', 'change password', 'pass'])
      expect(matchPlaces(all, words)[0], words).toMatchObject({
        id: 'password',
        title: 'Password',
        where: 'Profile › Security',
        href: '/dashboard/profile?section=security#password',
      })
  })

  it('opens the Default’s editor from “default”', () => {
    expect(matchPlaces(all, 'default')).toMatchObject([
      {
        id: 'upload-defaults',
        title: 'Default upload settings',
        where: 'Profile › Uploads',
        href: '/dashboard/profile?section=uploads#upload-profiles',
        intent: 'default',
      },
    ])
    // Nothing else is opened as a form: the rest are cards to go to.
    expect(all.filter(({ intent }) => intent).map(({ id }) => id)).toEqual([
      'upload-defaults',
    ])
  })

  it('lists one row for several names of the same card', () => {
    // The words for tokens and for screenshot tools both find Connections.
    expect(ids(matchPlaces(all, 'token'))).toEqual(['connections'])
    expect(ids(matchPlaces(all, 'script'))).toEqual(['connections'])
    // The Default is a row of the profiles list.
    const upload = ids(matchPlaces(all, 'upload'))
    expect(upload).toContain('upload-profiles')
    expect(upload).not.toContain('upload-defaults')
    expect(ids(matchPlaces(all, 'default'))).toEqual(['upload-defaults'])
  })

  it('keeps a page and the dialog opened over it as two answers', () => {
    const [files, tags] = ['files', 'manage-tags'].map((id) =>
      all.find((place) => place.id === id)!
    )
    expect(tags.href).toBe(files.href)
    expect(
      ids(matchPlaces([files, { ...tags, keywords: ['files'] }], 'files'))
    ).toEqual(['files', 'manage-tags'])
  })

  // What each word led to before Profile was rearranged, by where it leads now.
  it.each([
    ['username', 'account#profile-identity'],
    ['avatar', 'account#profile-identity'],
    ['vanity url', 'account#vanity-url'],
    ['custom url', 'account#vanity-url'],
    ['mfa', 'security#sign-in-security'],
    ['passkey', 'security#sign-in-security'],
    ['recovery codes', 'security#sign-in-security'],
    ['security', 'security#sign-in-security'],
    ['password', 'security#password'],
    ['credentials', 'security#password'],
    ['devices', 'security#active-sessions'],
    ['sign out everywhere', 'security#active-sessions'],
    ['logins', 'security#login-history'],
    ['itake', 'integrations#connections'],
    ['flameshot', 'integrations#connections'],
    ['uploader', 'integrations#connections'],
    ['upload token', 'integrations#connections'],
    ['api key', 'integrations#connections'],
    ['automation', 'integrations#connections'],
    ['claude', 'integrations#connections'],
    ['chatgpt', 'integrations#connections'],
    ['callbacks', 'integrations#webhooks'],
    ['presets', 'uploads#upload-profiles'],
    ['default profile', 'uploads#upload-profiles'],
    ['randomize', 'uploads#upload-profiles'],
    ['random names', 'uploads#upload-profiles'],
    ['default expiry', 'uploads#upload-profiles'],
    ['expiration', 'uploads#upload-profiles'],
    ['upload defaults', 'uploads#upload-profiles'],
    ['discord', 'embeds'],
    ['quota', 'data#storage'],
    ['backup', 'data#export'],
  ])('“%s” still leads to %s', (words, target) => {
    expect(matchPlaces(all, words)[0]?.href).toBe(
      `/dashboard/profile?section=${target}`
    )
  })

  it('leads a member’s “invite” to their own invites', () => {
    const own = placesFor(user('invites.create'), { agents: true })
    expect(matchPlaces(own, 'invite')[0]).toMatchObject({
      title: 'Invites',
      where: 'Profile',
      href: '/dashboard/profile?section=invites',
    })
  })
})

describe('every place lands somewhere', () => {
  // Each anchor Find links to is an element id some component renders.
  const sources: string[] = []
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name)
      if (statSync(path).isDirectory()) walk(path)
      else if (path.endsWith('.tsx')) sources.push(readFileSync(path, 'utf8'))
    }
  }
  walk(join(__dirname, '../../components'))
  const source = sources.join('\n')

  it.each(
    ALL_PLACES.filter(({ href }) => href.includes('#')).map(({ id, href }) => [
      id,
      href.split('#')[1],
    ])
  )('%s → #%s', (_id, anchor) => {
    expect(
      new RegExp(`id=(?:"${anchor}"|\\{embedded \\? '${anchor}')`).test(source),
      `no component renders id="${anchor}"`
    ).toBe(true)
  })

  it('names only sections Profile and Settings have', () => {
    const sections: Record<string, readonly string[]> = {
      '/dashboard/profile': PROFILE_SECTIONS,
      '/dashboard/settings': SETTINGS_SECTIONS,
    }
    for (const { id, href } of ALL_PLACES) {
      const url = new URL(href, 'http://flare.test')
      const known = sections[url.pathname]
      if (!known) continue
      expect(known, id).toContain(url.searchParams.get('section'))
    }
  })
})
