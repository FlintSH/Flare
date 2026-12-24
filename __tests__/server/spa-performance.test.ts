import {
  getShareIslandAssets,
  getSpaAssets,
  setAssetManifestForTest,
} from '@/server/html/manifest'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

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
    setAssetManifestForTest()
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
