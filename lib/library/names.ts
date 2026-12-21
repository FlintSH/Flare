/**
 * How the library's folder and tag names are validated. Browser components
 * should import the plain helpers from `./normalize`.
 */
import { z } from 'zod'

import {
  PLAIN_NAME_MESSAGE,
  isPlainName,
  nameKey,
  normalizeName,
} from './normalize'

export { PLAIN_NAME_MESSAGE, isPlainName, nameKey, normalizeName }

/** A normalized folder or tag name of 1 to `max` characters, in plain text. */
export function nameSchema(kind: 'folder' | 'tag', max: number) {
  const label = kind === 'folder' ? 'Folder' : 'Tag'
  return z
    .string()
    .transform(normalizeName)
    .pipe(
      z
        .string()
        .min(1, `Give your ${kind} a name.`)
        .max(max, `${label} names can be up to ${max} characters.`)
        .refine(isPlainName, PLAIN_NAME_MESSAGE)
    )
}
