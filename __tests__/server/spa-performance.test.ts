// @vitest-environment jsdom
import {
  captureEarlyLoginState,
  consumeEarlyLoginState,
} from '@/client/bootstrap'
import {
  getShareIslandAssets,
  getSpaAssets,
  resetAssetManifestCache,
  setAssetManifestForTest,
} from '@/server/html/manifest'
import { renderSpaShell } from '@/server/html/shell'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { DEFAULT_CONFIG } from '@/lib/config'

const TEST_MANIFEST = {
  'client/main.tsx': {
    file: 'assets/main-test.js',
    isEntry: true,
    css: ['assets/main-test.css'],
    imports: ['_vendor-react.js', '_spa-core.js'],
  },
  '_vendor-react.js': {
    file: 'assets/vendor-react-test.js',
  },
  '_spa-core.js': {
    file: 'assets/spa-core-test.js',
  },
  '_vendor-dashboard.js': {
    file: 'assets/vendor-dashboard-test.js',
  },
  '_dashboard-shared.js': {
    file: 'assets/dashboard-shared-test.js',
  },
  'client/pages/dashboard-shell.tsx': {
    file: 'assets/dashboard-shell-test.js',
    imports: ['_vendor-dashboard.js', '_dashboard-shared.js'],
  },
  'client/pages/dashboard-files.tsx': {
    file: 'assets/dashboard-files-test.js',
    imports: ['_dashboard-shared.js'],
  },
  'client/pages/auth-login.tsx': {
    file: 'assets/auth-login-test.js',
    imports: ['_spa-core.js'],
  },
  'client/share-island.tsx': {
    file: 'assets/share-island-test.js',
    isEntry: true,
    imports: ['_vendor-react.js'],
  },
}

describe('SPA active-route modulepreload and share-island isolation', () => {
  beforeEach(() => {
    setAssetManifestForTest(TEST_MANIFEST)
  })

  afterEach(() => {
    resetAssetManifestCache()
  })

  it('preloads active route chunks for /dashboard and /auth/login while isolating share-island', () => {
    const dashboardAssets = getSpaAssets('/dashboard')
    const loginAssets = getSpaAssets('/auth/login')
    const shareIslandAssets = getShareIslandAssets()

    // Ensure dist/client/.vite/manifest.json was loaded in production-style check
    expect(dashboardAssets.scripts).toHaveLength(1)
    expect(dashboardAssets.stylesheets).toHaveLength(1)
    expect(
      dashboardAssets.modulePreloads.some((href) =>
        href.includes('dashboard-files')
      )
    ).toBe(true)
    expect(
      dashboardAssets.modulePreloads.some((href) =>
        href.includes('dashboard-shell')
      )
    ).toBe(true)

    expect(
      loginAssets.modulePreloads.some((href) => href.includes('auth-login'))
    ).toBe(true)
    expect(
      loginAssets.modulePreloads.some((href) =>
        href.includes('dashboard-shell')
      )
    ).toBe(false)
    expect(
      loginAssets.modulePreloads.some((href) =>
        href.includes('dashboard-shared')
      )
    ).toBe(false)

    // Share island stays isolated from SPA chunks and emits no extra CSS.
    expect(shareIslandAssets.stylesheets).toHaveLength(0)
    expect(
      shareIslandAssets.modulePreloads.some(
        (href) =>
          href.includes('dashboard-') ||
          href.includes('spa-core') ||
          href.includes('vendor-dashboard')
      )
    ).toBe(false)
  })
})

describe('SSR login shell and early input handoff', () => {
  beforeEach(() => {
    setAssetManifestForTest(TEST_MANIFEST)
  })

  afterEach(() => {
    resetAssetManifestCache()
    document.body.innerHTML = ''
    delete window.__FLARE_EARLY_LOGIN__
    consumeEarlyLoginState()
  })

  it('renders an immediate login form in #root for /auth/login and escapes untrusted copy', async () => {
    const res = await renderSpaShell({
      config: DEFAULT_CONFIG,
      bootstrap: {
        path: '/auth/login',
        page: {
          kind: 'login',
          agentWaiting: true,
          registrationsEnabled: false,
          disabledMessage: '<script>alert(1)</script>Closed',
          oidcEnabled: true,
          oidcButtonText: 'SSO & "Team"',
          oidcAutoRedirect: false,
          recoveryEnabled: true,
          errorCode: 'OAuthSignin',
        },
      },
    })
    const html = await res.text()

    expect(html).toContain('<div id="root" data-ssr-login="1">')
    expect(html).toContain('id="email"')
    expect(html).toContain('id="password"')
    expect(html).toContain('Sign in to connect an agent to this account.')
    expect(html).toContain('Forgot your password?')
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;Closed')
    expect(html).toContain('SSO &amp; &quot;Team&quot;')
    expect(html).not.toContain('<script>alert(1)</script>')
    expect(html).toContain('rel="modulepreload"')
    expect(html).toContain('auth-login')
    expect(html).toContain('<style id="theme-initializer">')
  })

  it('escapes script-breaking characters and line separators in the bootstrap JSON', async () => {
    const payload = {
      xss: '</script><script>alert(1)</script>&\u2028\u2029',
    }
    const html = await (
      await renderSpaShell({ config: DEFAULT_CONFIG, bootstrap: payload })
    ).text()
    expect(html).not.toContain('</script><script>alert(1)')
    const json =
      /<script id="__FLARE_BOOTSTRAP__" type="application\/json">([\s\S]*?)<\/script>/.exec(
        html
      )![1]
    expect(json).toContain('\\u003c/script\\u003e\\u0026\\u2028\\u2029')
    expect(JSON.parse(json)).toEqual(payload)
  })

  it('skips the SSR password form when oidcAutoRedirect is enabled', async () => {
    const res = await renderSpaShell({
      config: DEFAULT_CONFIG,
      bootstrap: {
        path: '/auth/login',
        page: {
          kind: 'login',
          agentWaiting: false,
          registrationsEnabled: false,
          disabledMessage: '',
          oidcEnabled: true,
          oidcButtonText: 'Sign in with SSO',
          oidcAutoRedirect: true,
          recoveryEnabled: false,
        },
      },
    })
    const html = await res.text()
    expect(html).toContain('<div id="root"></div>')
    expect(html).not.toContain('data-ssr-login="1"')
  })

  it('captures typed credentials, focus, and early submit before React mounts, then clears them', () => {
    const root = document.createElement('div')
    root.innerHTML =
      '<form><input id="email" value="alice@example.com"><input id="password" value="s3cret!"></form>'
    document.body.appendChild(root)
    const email = root.querySelector<HTMLInputElement>('#email')!
    email.focus()
    email.setSelectionRange(2, 5)
    window.__FLARE_EARLY_LOGIN__ = {
      email: 'alice@example.com',
      password: 's3cret!',
      submitted: true,
    }

    captureEarlyLoginState(root)
    expect(window.__FLARE_EARLY_LOGIN__).toBeUndefined()

    const captured = consumeEarlyLoginState()
    expect(captured).toEqual({
      email: 'alice@example.com',
      password: 's3cret!',
      submitted: true,
      activeId: 'email',
      selectionStart: 2,
      selectionEnd: 5,
    })
    expect(consumeEarlyLoginState()).toBeNull()
  })
})
