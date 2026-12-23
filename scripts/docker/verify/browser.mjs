// Flare over HTTP, as a browser that keeps its cookies.

export function browse(origin) {
  const cookies = new Map()

  /** One request. `signedIn: false` sends it as somebody else. */
  async function request(path, init = {}) {
    const { signedIn = true, ...rest } = init
    const headers = new Headers(rest.headers)
    headers.set('origin', origin)
    if (signedIn && cookies.size)
      headers.set(
        'cookie',
        [...cookies].map(([name, value]) => `${name}=${value}`).join('; ')
      )
    const response = await fetch(new URL(path, origin), {
      redirect: 'manual',
      ...rest,
      headers,
    }).catch((error) => {
      // fetch says only "fetch failed"; what went wrong is the cause.
      const { message, code } = error.cause ?? error
      throw new Error(
        `${rest.method ?? 'GET'} ${path} got no answer: ${message || code}`
      )
    })
    if (signedIn)
      for (const cookie of response.headers.getSetCookie()) {
        const [pair] = cookie.split(';')
        const at = pair.indexOf('=')
        cookies.set(pair.slice(0, at), pair.slice(at + 1))
      }
    return response
  }

  /** The JSON answer of a request that must succeed. */
  async function json(path, init) {
    const response = await request(path, init)
    const text = await response.text()
    if (!response.ok)
      throw new Error(
        `${init?.method ?? 'GET'} ${path} answered ${response.status}: ${text.slice(0, 200)}`
      )
    return text ? JSON.parse(text) : null
  }

  const send = (method, path, body) =>
    json(path, {
      method,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })

  async function signIn(email, password) {
    const { csrfToken } = await json('/api/auth/csrf')
    await json('/api/auth/callback/credentials', {
      method: 'POST',
      body: new URLSearchParams({ csrfToken, json: 'true', email, password }),
    })
    const session = await json('/api/auth/session')
    if (session?.user?.email !== email) throw new Error('Nobody is signed in')
  }

  async function upload(name, type, bytes) {
    const form = new FormData()
    form.set('file', new File([bytes], name, { type }))
    form.set('visibility', 'PUBLIC')
    const { data } = await json('/api/files', { method: 'POST', body: form })
    if (data.size !== bytes.length)
      throw new Error(
        `${name} was stored with ${data.size} of ${bytes.length} bytes`
      )
    return data
  }

  return { request, json, send, signIn, upload }
}
