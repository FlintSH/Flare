/**
 * The disposable database of one suite: `flare_test_<suite>` on the server
 * FLARE_TEST_DATABASE_URL names, or null without it. The suites delete every
 * account, so the name is built here and no option can point elsewhere.
 */
export function testDatabaseUrl(
  suite: string,
  options: Record<string, string> = {}
): string | null {
  const raw = process.env.FLARE_TEST_DATABASE_URL
  if (!raw) return null
  const url = new URL(raw)
  if (
    !['postgres:', 'postgresql:'].includes(url.protocol) ||
    !['localhost', '127.0.0.1'].includes(url.hostname) ||
    url.pathname !== '/flare_test' ||
    url.search ||
    url.hash
  )
    throw new Error(
      'FLARE_TEST_DATABASE_URL must be a local PostgreSQL URL that ends in /flare_test, without options'
    )
  url.pathname += `_${suite}`
  url.search = new URLSearchParams(options).toString()
  return url.toString()
}
