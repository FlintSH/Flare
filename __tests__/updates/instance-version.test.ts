// @vitest-environment jsdom
import { createElement } from 'react'

import type { BuildInfo, UpdateInfo } from '@/types/dto/updates'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { InstanceVersion } from '@/components/settings/instance-version'

const fetchMock = vi.fn<typeof fetch>()

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const installedSha = '1111111aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const latestSha = '2222222bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
const repositoryUrl = 'https://github.com/FlintSH/Flare'
const installedCommitUrl = `${repositoryUrl}/commit/${installedSha}`
const latestCommitUrl = `${repositoryUrl}/commit/${latestSha}`
const rollingReleaseUrl = `${repositoryUrl}/releases/tag/rolling`

const rollingBuild: BuildInfo = {
  version: '2.0.0',
  channel: 'rolling',
  commitSha: installedSha,
  commitUrl: installedCommitUrl,
}

const rollingUpdate: UpdateInfo = {
  currentVersion: '2.0.0',
  channel: 'rolling',
  hasUpdate: true,
  latestVersion: 'rolling',
  releaseUrl: rollingReleaseUrl,
  latestCommitSha: latestSha,
  latestCommitUrl,
  message: 'A new rolling release is available.',
}

function respond(updateInfo: UpdateInfo) {
  fetchMock.mockResolvedValueOnce(Response.json(updateInfo))
}

function show(buildInfo: BuildInfo) {
  render(createElement(InstanceVersion, { buildInfo }))
}

const checkButton = () =>
  screen.getByRole('button', { name: 'Check for updates' })

function links() {
  return screen.queryAllByRole('link').map((link) => ({
    href: link.getAttribute('href'),
    content: link.textContent,
  }))
}

describe('instance version', () => {
  it('checks a rolling build when the card opens and links both commits separately from the release', async () => {
    respond(rollingUpdate)
    show(rollingBuild)

    expect(screen.getByRole('status').textContent).toBe('Checking for updates…')
    expect(checkButton()).toHaveProperty('disabled', true)
    await screen.findByText('Update available')
    expect(links()).toEqual([
      { href: installedCommitUrl, content: installedSha.slice(0, 7) },
      { href: rollingReleaseUrl, content: 'Update available' },
      { href: latestCommitUrl, content: latestSha.slice(0, 7) },
    ])
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('shows only the installed commit when the rolling release is current', async () => {
    respond({
      ...rollingUpdate,
      hasUpdate: false,
      latestCommitSha: installedSha,
      latestCommitUrl: installedCommitUrl,
      message: 'You are running the latest rolling release.',
    })
    show(rollingBuild)

    await screen.findByText('You are running the latest rolling release.')
    expect(links()).toEqual([
      { href: installedCommitUrl, content: installedSha.slice(0, 7) },
    ])
  })

  it('keeps the rolling release link usable when the incoming commit is unavailable', async () => {
    respond({
      ...rollingUpdate,
      latestCommitSha: undefined,
      latestCommitUrl: undefined,
    })
    show(rollingBuild)

    await screen.findByText('Update available')
    expect(links()).toEqual([
      { href: installedCommitUrl, content: installedSha.slice(0, 7) },
      { href: rollingReleaseUrl, content: 'Update available' },
    ])
  })

  it('checks a stable build only when asked, and says when a check failed', async () => {
    const releaseUrl = `${repositoryUrl}/releases/tag/v2.1.0`
    show({ ...rollingBuild, channel: 'stable' })
    expect(fetchMock).not.toHaveBeenCalled()

    fetchMock.mockResolvedValueOnce(
      Response.json({ error: 'Failed to check for updates' }, { status: 500 })
    )
    fireEvent.click(checkButton())
    await screen.findByText('Update check failed. Try again.')
    expect(links()).toEqual([])

    respond({
      currentVersion: '2.0.0',
      channel: 'stable',
      hasUpdate: true,
      latestVersion: '2.1.0',
      releaseUrl,
      message: 'A new version is available.',
    })
    fireEvent.click(checkButton())
    await screen.findByText('Update available: 2.1.0')
    expect(links()).toEqual([
      { href: releaseUrl, content: 'Update available: 2.1.0' },
    ])
  })
})
