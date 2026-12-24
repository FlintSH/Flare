import { useEffect, useState } from 'react'

import { StreamLanguage, type StreamParser } from '@codemirror/language'
import { tags } from '@lezer/highlight'
import type { Extension } from '@uiw/react-codemirror'

import type { Language } from '@/lib/files/file-kind'

const legacy = (parser: StreamParser<unknown>): Extension =>
  StreamLanguage.define(parser)

/**
 * Each grammar is downloaded when a file in its language is shown, so a page
 * carries the one it needs instead of all of them.
 */
const GRAMMARS: Record<Exclude<Language, 'text'>, () => Promise<Extension>> = {
  html: async () => (await import('@codemirror/lang-html')).html(),
  css: async () => (await import('@codemirror/lang-css')).css(),
  javascript: async () =>
    (await import('@codemirror/lang-javascript')).javascript(),
  jsx: async () =>
    (await import('@codemirror/lang-javascript')).javascript({ jsx: true }),
  typescript: async () =>
    (await import('@codemirror/lang-javascript')).javascript({
      typescript: true,
    }),
  tsx: async () =>
    (await import('@codemirror/lang-javascript')).javascript({
      jsx: true,
      typescript: true,
    }),
  json: async () => (await import('@codemirror/lang-json')).json(),
  python: async () => (await import('@codemirror/lang-python')).python(),
  // GitHub-flavoured, so task boxes such as [x] aren't read as links.
  markdown: async () => {
    const { markdown, markdownLanguage } =
      await import('@codemirror/lang-markdown')
    return markdown({ base: markdownLanguage })
  },
  yaml: async () => (await import('@codemirror/lang-yaml')).yaml(),
  java: async () => (await import('@codemirror/lang-java')).java(),
  sql: async () => (await import('@codemirror/lang-sql')).sql(),
  xml: async () => (await import('@codemirror/lang-xml')).xml(),
  wasm: async () => (await import('@codemirror/lang-wast')).wast(),
  c: async () => (await import('@codemirror/lang-cpp')).cpp(),
  cpp: async () => (await import('@codemirror/lang-cpp')).cpp(),
  rust: async () => (await import('@codemirror/lang-rust')).rust(),
  php: async () => (await import('@codemirror/lang-php')).php(),
  go: async () => (await import('@codemirror/lang-go')).go(),
  sass: async () => (await import('@codemirror/lang-sass')).sass(),
  scss: async () => (await import('@codemirror/lang-sass')).sass(),
  less: async () => (await import('@codemirror/lang-less')).less(),
  // CodeMirror has no Lezer grammars for these, so they use its ports of the
  // CodeMirror 5 modes.
  shell: async () =>
    legacy((await import('@codemirror/legacy-modes/mode/shell')).shell),
  diff: async () =>
    legacy((await import('@codemirror/legacy-modes/mode/diff')).diff),
  toml: async () =>
    legacy((await import('@codemirror/legacy-modes/mode/toml')).toml),
  // Keys and values read like YAML's: a property, then a string.
  ini: async () => {
    const { properties } =
      await import('@codemirror/legacy-modes/mode/properties')
    return legacy({
      ...properties,
      tokenTable: {
        def: tags.propertyName,
        quote: tags.string,
        header: tags.heading,
      },
    })
  },
}

/** Plain text gets no grammar, so prose and logs aren't coloured as code. */
export const NO_GRAMMAR: Extension = []

export async function loadCodeGrammar(language: Language): Promise<Extension> {
  return language === 'text' ? NO_GRAMMAR : GRAMMARS[language]()
}

/**
 * A language's grammar, or nothing while it downloads. It is asked for with
 * the file's text, and the text waits for it, so code never appears plain and
 * then takes on its colours.
 */
export function useCodeGrammar(language: Language): Extension | undefined {
  const [loaded, setLoaded] = useState<{
    language: Language
    grammar: Extension
  }>()

  useEffect(() => {
    let current = true
    const settle = (grammar: Extension) => {
      if (current) setLoaded({ language, grammar })
    }
    // A file whose grammar can't be fetched still reads, without colours.
    loadCodeGrammar(language).then(settle, () => settle(NO_GRAMMAR))
    return () => {
      current = false
    }
  }, [language])

  if (language === 'text') return NO_GRAMMAR
  return loaded?.language === language ? loaded.grammar : undefined
}
