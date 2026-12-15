import { nanoid } from 'nanoid'

import { fileExtension } from './name'

function splitExtension(name: string) {
  const suffix = fileExtension(name)
  return {
    stem: suffix ? name.slice(0, -suffix.length) : name,
    extension: suffix.slice(1).toLowerCase(),
  }
}

function withExtension(base: string, extension: string): string {
  return extension ? `${base}.${extension}` : base
}

export function generateRandomFileName(originalName: string): string {
  return withExtension(nanoid(6), splitExtension(originalName).extension)
}

/**
 * The filename part of a new file's URL: lowercase ASCII letters, digits and
 * hyphens, plus a recognized extension. A name with no ASCII letters or digits
 * gets a random base instead of a bare dot-file such as `.png`.
 *
 * Uniqueness is not decided here. Publication (lib/uploads/finalize.ts) checks
 * the URL under the owner's row lock and adds a suffix when it is taken.
 */
export function urlSafeFilename(
  originalName: string,
  randomize: boolean = false
): string {
  if (randomize) return generateRandomFileName(originalName)
  const { stem, extension } = splitExtension(originalName)
  const base = stem
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return withExtension(base || nanoid(6), extension)
}
