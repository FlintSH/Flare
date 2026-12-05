import { filePasswordHint } from '@/lib/files/password-policy'

/** Field attributes that connect a password input to its hint. */
export function filePasswordFieldProps(id: string, password: string) {
  const invalid = Boolean(password && filePasswordHint(password))
  return {
    'aria-invalid': invalid,
    'aria-describedby': invalid ? id : undefined,
  }
}
