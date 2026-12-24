import {
  type Language,
  extensionOf,
  languageExtension,
  namesLanguage,
} from './file-kind'

/**
 * The name with its extension changed to `language`'s: `notes` becomes
 * `notes.py`, and `notes.md` becomes `notes.py`. An extension that names no
 * language, such as `report.final`, stays part of the name. An empty name
 * starts from `paste`.
 */
export function renameForLanguage(typed: string, language: Language) {
  const name = typed.trim() || 'paste'
  const extension = extensionOf(name)
  const stem =
    extension && namesLanguage(extension)
      ? name.slice(0, -(extension.length + 1))
      : name
  return `${stem || 'paste'}.${languageExtension(language)}`
}
