import { z } from 'zod'

import {
  PUBLIC_ID_PATTERN,
  RESERVED_PUBLIC_IDS,
  URL_ID_LENGTH,
  VANITY_ID_MAX_LENGTH,
  VANITY_ID_MIN_LENGTH,
  isReservedPublicId,
  isUrlIdDraft,
  vanityIdDraft,
} from './public-id-rules'

export {
  PUBLIC_ID_PATTERN,
  RESERVED_PUBLIC_IDS,
  URL_ID_LENGTH,
  VANITY_ID_MAX_LENGTH,
  VANITY_ID_MIN_LENGTH,
  isReservedPublicId,
  isUrlIdDraft,
  vanityIdDraft,
}

const RESERVED_MESSAGE = 'This URL path is reserved and cannot be used'

const urlIdMessage = `URL ID must be ${URL_ID_LENGTH} alphanumeric characters`

const urlIdCharacters = z
  .string()
  .regex(/^[A-Za-z0-9]*$/, urlIdMessage)
  .length(URL_ID_LENGTH, urlIdMessage)

/** File URLs use an ID as written, so letter case counts. */
export const urlIdSchema = urlIdCharacters.refine(
  (id) => !isReservedPublicId(id),
  RESERVED_MESSAGE
)

/** Like a URL ID, it is used as written, so letter case counts. */
export const vanityIdSchema = z
  .string()
  .min(
    VANITY_ID_MIN_LENGTH,
    `Vanity URL must be at least ${VANITY_ID_MIN_LENGTH} characters`
  )
  .max(
    VANITY_ID_MAX_LENGTH,
    `Vanity URL must be at most ${VANITY_ID_MAX_LENGTH} characters`
  )
  .regex(
    /^[A-Za-z0-9][A-Za-z0-9-]*[A-Za-z0-9]$/,
    'Vanity URL must start and end with alphanumeric characters and can contain hyphens'
  )
  .refine((id) => !isReservedPublicId(id), RESERVED_MESSAGE)
