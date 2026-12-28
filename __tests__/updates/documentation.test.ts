import { describe, expect, it } from 'vitest'

import { getDocumentationUrl } from '@/lib/documentation'

describe('documentation links', () => {
  it('opens the handbook of the installed stable release', () => {
    const build = { version: '3.12.7', channel: 'stable' as const }

    expect(getDocumentationUrl(build)).toBe(
      'https://flintsh.github.io/Flare/versions/v3.12.7/'
    )
    expect(getDocumentationUrl(build, 'hosting/docker.html')).toBe(
      'https://flintsh.github.io/Flare/versions/v3.12.7/hosting/docker.html'
    )
  })

  it('opens the rolling handbook on rolling builds, whatever their version', () => {
    const build = { version: '3.12.7', channel: 'rolling' as const }

    expect(getDocumentationUrl(build)).toBe(
      'https://flintsh.github.io/Flare/rolling/'
    )
    expect(getDocumentationUrl(build, 'hosting/docker.html')).toBe(
      'https://flintsh.github.io/Flare/rolling/hosting/docker.html'
    )
  })
})
