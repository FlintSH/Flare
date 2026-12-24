/** On Node.js, Vitest loads `__tests__/fixtures/bun-password.ts` instead. */
export const { hash, verify } = Bun.password
