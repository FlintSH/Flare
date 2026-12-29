// @vitest-environment jsdom
import { createElement, useEffect, useLayoutEffect, useRef } from 'react'

import { cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { PasteEditor } from '@/components/paste/paste-editor'

vi.mock('next-themes', () => ({ useTheme: () => ({ resolvedTheme: 'dark' }) }))
vi.mock('@/components/file/viewer/components/code-grammar', () => ({
  NO_GRAMMAR: [],
  useCodeGrammar: () => null,
}))
vi.mock('@/components/file/viewer/components/code-theme', () => ({
  codeViewerTheme: () => [],
}))
vi.mock('@uiw/react-codemirror', () => {
  function MockCodeMirror({
    autoFocus,
    onCreateEditor,
  }: {
    autoFocus?: boolean
    onCreateEditor?: (view: { focus: () => void }) => void
  }) {
    const ref = useRef<HTMLDivElement>(null)
    const created = useRef(false)
    useLayoutEffect(() => {
      if (!ref.current || created.current) return
      created.current = true
      onCreateEditor?.({ focus: () => ref.current?.focus() })
    }, [onCreateEditor])
    useEffect(() => {
      if (autoFocus) ref.current?.focus()
    }, [autoFocus])
    return createElement('div', {
      ref,
      tabIndex: 0,
      role: 'textbox',
      'aria-label': 'Paste content',
    })
  }
  return {
    default: MockCodeMirror,
    EditorView: {
      theme: () => [],
      contentAttributes: { of: () => [] },
      lineWrapping: [],
    },
  }
})

const stubFinePointer = (matches: boolean) =>
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: vi.fn(() => ({ matches })),
  })

const renderEditor = (disabled = false) =>
  render(
    createElement(PasteEditor, {
      value: '',
      onChange: () => {},
      language: 'text',
      onSubmit: () => {},
      disabled,
      describedBy: 'hint',
    })
  )

beforeEach(() => stubFinePointer(true))
afterEach(() => {
  cleanup()
  document.body.innerHTML = ''
})

describe('PasteEditor autofocus', () => {
  it('keeps focus on another input focused before the editor loaded', () => {
    const filename = document.createElement('input')
    filename.setAttribute('aria-label', 'Filename')
    document.body.appendChild(filename)
    filename.focus()
    renderEditor()
    expect(document.activeElement).toBe(filename)
  })

  it('focuses on fine-pointer devices when body or current-page nav link is focused', () => {
    const { getByRole } = renderEditor()
    expect(document.activeElement).toBe(
      getByRole('textbox', { name: 'Paste content' })
    )
    cleanup()
    const navLink = document.createElement('a')
    navLink.href = '/dashboard/paste'
    navLink.setAttribute('aria-current', 'page')
    document.body.appendChild(navLink)
    navLink.focus()
    const second = renderEditor()
    expect(document.activeElement).toBe(
      second.getByRole('textbox', { name: 'Paste content' })
    )
  })

  it('does not autofocus when disabled or on coarse-pointer devices', () => {
    renderEditor(true)
    expect(document.activeElement).toBe(document.body)
    cleanup()
    stubFinePointer(false)
    renderEditor(false)
    expect(document.activeElement).toBe(document.body)
  })
})
