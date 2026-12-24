/** Why a form's last request failed. */
export function FormError({ error }: { error: string | null | undefined }) {
  if (!error) return null
  return (
    <p role="alert" className="text-sm text-destructive">
      {error}
    </p>
  )
}
