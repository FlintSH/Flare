import { type EditorView, StateEffect } from '@uiw/react-codemirror'

import type { PluginProblem } from '@/lib/plugins/manifest'

/** The plugin a new editor opens with. */
export const STARTER = `import { definePlugin } from 'flare-plugin'

export default definePlugin({
  name: 'Tag documents',
  version: '1.0.0',
  description: 'Tags PDFs as documents.',
  permissions: ['files:organize'],

  onUpload(upload) {
    if (upload.type === 'application/pdf') return { tags: ['document'] }
  },

  tests: [
    {
      name: 'Tags a PDF',
      upload: { name: 'invoice.pdf', type: 'application/pdf' },
      expect: { changes: { tags: ['document'] } },
    },
    {
      name: 'Leaves images alone',
      upload: { name: 'photo.png', type: 'image/png' },
      expect: null,
    },
  ],
})
`

export const NO_PROBLEMS: PluginProblem[] = []

/** Marks the lines Flare found problems on. */
export const setProblems = StateEffect.define<PluginProblem[]>()

export const errorWords = (failure: unknown, fallback: string) =>
  failure instanceof Error ? failure.message : fallback

/** Puts the cursor at the start of `line` and scrolls to it. */
export function moveTo(editor: EditorView | null, line: number) {
  if (!editor) return
  const { doc } = editor.state
  const at = doc.line(Math.min(Math.max(line, 1), doc.lines)).from
  editor.dispatch({ selection: { anchor: at }, scrollIntoView: true })
  editor.focus()
}

/** The line above the code: what Flare's last check found. */
export function checkWords(
  checkError: string,
  current: boolean,
  problems: PluginProblem[]
) {
  if (checkError) return checkError
  if (!current) return 'Checking…'
  if (!problems.length) return 'No problems'
  return `${problems.length} ${problems.length === 1 ? 'problem' : 'problems'}`
}
