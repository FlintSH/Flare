import { useMemo } from 'react'

import CodeMirror, { EditorView, type Extension } from '@uiw/react-codemirror'
import { useTheme } from 'next-themes'

import {
  NO_GRAMMAR,
  useCodeGrammar,
} from '@/components/file/viewer/components/code-grammar'
import { codeViewerTheme } from '@/components/file/viewer/components/code-theme'

import type { Language } from '@/lib/files/file-kind'

/** How tall the editor starts, and the most it grows before it scrolls. */
const EDITOR_SIZE = EditorView.theme({
  // CodeMirror's way to a minimum height: the gutter runs the full height.
  '.cm-content, .cm-gutter': { minHeight: '18rem' },
  '.cm-content': { caretColor: 'hsl(var(--foreground))' },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'hsl(var(--foreground))' },
  '.cm-placeholder': { color: 'hsl(var(--muted-foreground))' },
  '@media (max-width: 639px)': {
    '.cm-content, .cm-gutter': { minHeight: '14rem' },
  },
})

/**
 * Ctrl+Enter, or ⌘+Enter on Apple devices: CodeMirror's Mod-Enter, which
 * its default keymap would turn into a blank line.
 */
function isModEnter(event: React.KeyboardEvent) {
  if (event.key !== 'Enter' || event.altKey || event.shiftKey) return false
  const apple = /Mac|iPhone|iPad|iPod/.test(navigator.platform)
  return apple
    ? event.metaKey && !event.ctrlKey
    : event.ctrlKey && !event.metaKey
}

/**
 * Whether focusing the editor on creation won't pull focus out of a control
 * the user already moved into while the lazy editor chunk loaded.
 */
function shouldAutoFocus(disabled: boolean | undefined): boolean {
  if (disabled || !window.matchMedia('(pointer: fine)').matches) return false
  const active = document.activeElement
  if (
    !active ||
    active === document.body ||
    active === document.documentElement
  )
    return true
  // Clicking the Paste nav link leaves focus on that current-page link.
  return (
    active.tagName === 'A' && active.getAttribute('aria-current') === 'page'
  )
}

/**
 * The paste's text, in the share page's own code view so it looks as it
 * will to recipients. Tab indents; Escape then Tab leaves, as in every
 * CodeMirror editor.
 */
export function PasteEditor({
  value,
  onChange,
  language,
  onSubmit,
  disabled,
  describedBy,
  label = 'Paste content',
}: {
  value: string
  onChange: (value: string) => void
  language: Language
  /** Ctrl/⌘+Enter. */
  onSubmit: () => void
  disabled?: boolean
  describedBy: string
  label?: string
}) {
  const grammar = useCodeGrammar(language)
  const { resolvedTheme } = useTheme()
  const dark = resolvedTheme !== 'light'
  const extensions = useMemo(
    (): Extension[] => [
      // Typing never waits for a grammar; colours arrive when it does.
      grammar ?? NO_GRAMMAR,
      codeViewerTheme(dark),
      EDITOR_SIZE,
      EditorView.contentAttributes.of({
        'aria-label': label,
        'aria-describedby': describedBy,
      }),
      ...(language === 'markdown' ? [EditorView.lineWrapping] : []),
    ],
    [grammar, dark, describedBy, language, label]
  )

  return (
    <CodeMirror
      value={value}
      onChange={onChange}
      extensions={extensions}
      editable={!disabled}
      readOnly={disabled}
      theme="none"
      placeholder="Paste or type here"
      // People arrive to paste; a phone's keyboard waits for a tap, and a lazy
      // editor must not pull focus from another control the user already focused.
      autoFocus={false}
      onCreateEditor={(view) => {
        if (shouldAutoFocus(disabled)) view.focus()
      }}
      basicSetup={{
        lineNumbers: true,
        foldGutter: false,
        highlightActiveLine: false,
        highlightActiveLineGutter: false,
        autocompletion: false,
        searchKeymap: false,
      }}
      // Caught before the editor sees it, so it submits instead.
      onKeyDownCapture={(event) => {
        if (!isModEnter(event)) return
        event.preventDefault()
        event.stopPropagation()
        onSubmit()
      }}
      className="font-mono text-[13px] sm:text-sm"
    />
  )
}
