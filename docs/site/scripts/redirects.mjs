import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'

// Pages that were merged into others, and where their content went. Release
// notes, chats and other projects still link to the old addresses.
export const redirects = {
  'admin/agents': 'guide/agents.html#switch-it-on-for-your-instance',
  'admin/maintenance': 'admin/#before-you-delete-anything',
  'admin/setup': 'hosting/docker.html#create-your-account',
  'admin/users': 'admin/roles.html',
  'api/archives': 'api/files.html#read-one-file-from-a-shared-archive',
  'api/authentication': 'api/',
  'api/endpoint-inventory': 'api/#which-routes-take-a-token',
  'api/recipes': 'api/files.html',
  'api/short-links': 'api/#shorten-a-link',
  demos: '',
  faq: 'guide/',
  'guide/appearance': 'guide/account.html',
  'guide/archives': 'guide/library.html#archives',
  'guide/embeds': 'guide/sharing.html#what-a-pasted-link-shows',
  'guide/folders': 'guide/library.html#share-a-folder',
  'guide/invites': 'admin/roles.html#accounts-and-sign-up',
  'guide/moving-around': 'guide/library.html#find-a-file',
  'guide/security': 'guide/account.html',
  'guide/short-links': 'guide/pastes.html#short-links',
  'guide/tags': 'guide/library.html#automatic-tags',
  'guide/upload-profiles': 'guide/uploading.html#upload-settings-and-profiles',
  'hosting/index': 'hosting/docker.html',
}

// A heading that moved along keeps its address, so the reader's own hash is
// passed on unless the new address names one.
const movedPage = (url) => `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>This page has moved</title>
    <link rel="canonical" href="${url}" />
    <script>
      location.replace('${url}'${url.includes('#') ? '' : ' + location.hash'})
    </script>
    <noscript><meta http-equiv="refresh" content="0; url=${url}" /></noscript>
  </head>
  <body>
    <p>This page has moved. <a href="${url}">Open it at its new address</a>.</p>
  </body>
</html>
`

/** VitePress calls this once the pages are built. */
export async function writeRedirects({ outDir, site }) {
  for (const [from, to] of Object.entries(redirects)) {
    const file = resolve(outDir, `${from}.html`)
    await mkdir(dirname(file), { recursive: true })
    // `wx` fails when a page has this address again.
    await writeFile(file, movedPage(site.base + to), { flag: 'wx' })
  }
}
