import { css } from '@codemirror/lang-css'
import { html } from '@codemirror/lang-html'
import CodeMirror from '@uiw/react-codemirror'

const EXTENSIONS = { css: [css()], html: [html()] }

export interface CodeFieldProps {
  /** Names the plain field that stands in when this one can't load. */
  label: string
  value: string
  onChange: (value: string) => void
  language: keyof typeof EXTENSIONS
  theme: 'light' | 'dark'
  className?: string
}

export default function CodeField({
  value,
  onChange,
  language,
  theme,
  className,
}: CodeFieldProps) {
  return (
    <CodeMirror
      value={value}
      height="200px"
      extensions={EXTENSIONS[language]}
      onChange={onChange}
      theme={theme}
      className={className}
    />
  )
}
