import { filePasswordHint } from '@/lib/files/password-rules'

/** The rule for a new file password, shown once the entered value breaks it. */
export function FilePasswordHint({
  id,
  password,
}: {
  id: string
  password: string
}) {
  const hint = password ? filePasswordHint(password) : null
  if (!hint) return null
  return (
    <p id={id} className="text-sm text-destructive">
      {hint}
    </p>
  )
}
