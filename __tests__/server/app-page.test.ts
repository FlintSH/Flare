import { renderSpaShell } from '@/server/html/shell'
import { expect, it } from 'vitest'

import { DEFAULT_CONFIG } from '@/lib/config'

it('puts the theme in the head and escapes the start data', async () => {
  const bootstrap = {
    title: '</script><script>alert(1)</script>&\u2028\u2029',
  }
  const html = await (
    await renderSpaShell({ config: DEFAULT_CONFIG, bootstrap })
  ).text()

  expect(html.split('</head>')[0]).toMatch(
    /<style id="theme-initializer">[^<]*--background:/
  )
  const json =
    /<script id="__FLARE_BOOTSTRAP__" type="application\/json">([\s\S]*?)<\/script>/.exec(
      html
    )![1]
  expect(json).toContain('\\u003c/script\\u003e\\u0026\\u2028\\u2029')
  expect(JSON.parse(json)).toEqual(bootstrap)
})
