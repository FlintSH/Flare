// @vitest-environment jsdom
import { createElement } from 'react'

import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { CustomizationStudio } from '@/components/customization/customization-studio'

import { DEFAULT_CUSTOMIZATION } from '@/lib/customization/schema'
import { EMBED_LIMITS } from '@/lib/embeds/defaults'

vi.mock('@/lib/router/navigation', () => ({
  useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }),
}))
vi.mock('@/lib/auth/client', () => ({
  useSession: () => ({
    status: 'authenticated',
    data: {
      user: {
        id: 'u1',
        name: 'Ada',
        permissions: ['files.share'],
        roles: [],
      },
    },
  }),
}))

afterEach(cleanup)

describe('appearance studio', () => {
  function mount() {
    render(
      createElement(CustomizationStudio, {
        initialState: DEFAULT_CUSTOMIZATION,
        creditsFooter: true,
      })
    )
    return within(
      screen.getByRole('navigation', { name: 'Appearance sections' })
    )
  }

  it('edits the embed inside the draft and previews it', () => {
    const nav = mount()
    fireEvent.click(nav.getByRole('button', { name: 'Embeds' }))
    expect(
      screen.queryByRole('region', { name: 'Appearance preview' })
    ).toBeNull()
    const preview = within(
      screen.getByRole('region', { name: 'Embed preview' })
    )
    const chat = () =>
      within(preview.getByText('In a chat app').closest('figure')!)
    expect(screen.getByText('Published appearance')).toBeTruthy()

    expect(
      screen
        .getByRole('button', { name: /Direct media/ })
        .getAttribute('aria-pressed')
    ).toBe('true')
    expect(chat().queryByText('a-little-inspiration.png (1.8 MB)')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /Rich embed/ }))
    expect(chat().getByText('a-little-inspiration.png (1.8 MB)')).toBeTruthy()
    expect(chat().getByText('Uploaded by you')).toBeTruthy()
    expect(screen.getByText('Unsaved changes')).toBeTruthy()

    const title = screen.getByLabelText('Title') as HTMLInputElement
    expect(title.value).toBe('{{filename}} ({{size}})')
    expect(title.maxLength).toBe(EMBED_LIMITS.title)
    expect(
      (screen.getByLabelText('Description') as HTMLTextAreaElement).maxLength
    ).toBe(EMBED_LIMITS.description)
    fireEvent.change(title, {
      target: { value: '{{filename}} on {{instanceName}}' },
    })
    expect(chat().getByText('a-little-inspiration.png on Flare')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Author'), {
      target: { value: '{{uploader}} · {{views}} views' },
    })
    expect(chat().getByText('you · 128 views')).toBeTruthy()

    const personal = screen.getByRole('switch', {
      name: 'Let people design their own',
    })
    expect(personal.getAttribute('aria-checked')).toBe('true')
    fireEvent.click(personal)
    expect(personal.getAttribute('aria-checked')).toBe('false')

    // The draft survives a visit to another section.
    fireEvent.click(nav.getByRole('button', { name: 'Identity' }))
    fireEvent.click(nav.getByRole('button', { name: 'Embeds' }))
    expect((screen.getByLabelText('Title') as HTMLInputElement).value).toBe(
      '{{filename}} on {{instanceName}}'
    )
    expect(
      screen
        .getByRole('switch', { name: 'Let people design their own' })
        .getAttribute('aria-checked')
    ).toBe('false')
  })
})
