import { z } from 'zod'

import {
  ACCOUNT_NAME_MIN_LENGTH,
  ACCOUNT_PASSWORD_MIN_LENGTH,
  PASSWORD_MAX_BYTES,
  fitsPasswordHash,
} from './account-rules'

export const accountNameSchema = z
  .string()
  .min(ACCOUNT_NAME_MIN_LENGTH, 'Username is required')
  .refine((value) => !value.includes('\0'), 'Use a plain-text name.')

export const accountEmailSchema = z.string().email()

export const accountPasswordSchema = z
  .string()
  .min(
    ACCOUNT_PASSWORD_MIN_LENGTH,
    `Password must be at least ${ACCOUNT_PASSWORD_MIN_LENGTH} characters`
  )
  .refine(
    fitsPasswordHash,
    `Password must use at most ${PASSWORD_MAX_BYTES} bytes.`
  )
