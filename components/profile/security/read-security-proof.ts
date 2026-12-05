/** The confirmation `SecurityProof` collected, read from its form. */
export function readSecurityProof(form: HTMLFormElement) {
  const data = new FormData(form)
  return {
    password: (data.get('proof-password') as string) || undefined,
    code: (data.get('proof-code') as string) || undefined,
  }
}
