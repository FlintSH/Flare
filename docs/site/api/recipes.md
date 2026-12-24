---
title: Integration recipes
description: Practical cURL and Node.js recipes for uploads, pagination, chunking, and webhook receivers.
---

# Integration recipes

These examples call your own Flare instance. Set `FLARE_URL` to its origin, such as `https://files.example.com`, and provide `FLARE_TOKEN` through your local environment or your automation platform's secret store. Pick a token with the scopes each recipe needs, and ensure its owner currently holds the corresponding [role permissions](./authentication#scopes-and-account-roles). Upload recipes need `files.upload`, metadata listing needs `files.read`, and link creation needs `links.create`.

The Node.js examples use Node 20+ built-ins. Save each complete JavaScript example as a `.mjs` file and run it with `node`. There is no Flare SDK package to install.

## Upload from a shell

**Scope:** `files:upload` · **Tools:** cURL; jq if extracting a field

```sh
curl --fail-with-body \
  -H "Authorization: Bearer $FLARE_TOKEN" \
  -F 'file=@./screenshot.png' \
  "$FLARE_URL/api/files"
```

To capture the share link with jq while preserving an HTTP failure:

```bash
set -o pipefail
curl --fail-with-body --silent --show-error \
  -H "Authorization: Bearer $FLARE_TOKEN" \
  -F 'file=@./screenshot.png' \
  "$FLARE_URL/api/files" | jq -r '.data.pageUrl'
```

Use `X-Upload-Profile` to select a saved profile, or give the token [upload settings](./authentication#upload-settings-on-a-token) in the dashboard: a profile to follow, settings of its own, or both. A token with upload settings keeps your script's policy on the Flare side; the script only needs to send the file, and a request that asks for something else is refused with `403`.

To file the upload in a folder, name it before the bytes are sent. `none` keeps it unfiled even when the token's settings or the account's default profile save a folder:

```sh
curl --fail-with-body \
  -H "Authorization: Bearer $FLARE_TOKEN" \
  -H "X-Upload-Folder: $FLARE_FOLDER_ID" \
  -F 'file=@./screenshot.png' \
  "$FLARE_URL/api/files"
```

Leave the header out to let saved settings decide: the token's own folder, then the profile's. Upload profiles can save a folder as `folderId`, and their exported recipe files carry it; importing a recipe into another account leaves out a folder that account doesn't have, as [Export to file and import](/guide/upload-profiles#export-to-file-and-import) describes. A token with upload settings that name a folder refuses a different `X-Upload-Folder`, including `none`.

## Upload from Node.js

**Scope:** `files:upload`

[Download the runnable upload/receiver example](/integrations.mjs), or read its [repository source](https://github.com/FlintSH/Flare/blob/main/examples/integrations.mjs).

```sh
# From a repository checkout:
node examples/integrations.mjs upload ./screenshot.png

# If you downloaded the example directly:
node integrations.mjs upload ./screenshot.png

# Name the MIME type of a text format the example doesn't list:
node integrations.mjs upload ./server.log text/plain
```

It builds a `FormData` body with the `file` field, names the MIME type of SVG, TIFF, and common text files by extension, and prints the response JSON. Flare detects most other images, PDFs, archives, audio, and video from their first bytes. Text formats the example doesn't list, such as `.log` or `.yaml`, have no recognizable bytes and are stored as `application/octet-stream` unless you pass their type as the optional final argument. That argument overrides the example's own choice, and Flare checks it against the detected bytes. Instances older than 3.2.0 refuse images, archives, and other detectable files without their type, so pass it there. Read the share URL from `data.pageUrl` (`data.url` and `data.copyText` are compatibility aliases).

The client reads the file into memory, making it convenient for screenshots and small artifacts. For larger files, use the chunked recipe below or cURL's file upload.

## Read your library timeline

**Scope:** `files:read` · Account permission: **`files.read`**

The downloadable example client can return account-wide calendar counts without loading all file metadata:

```sh
node examples/integrations.mjs timeline America/Los_Angeles
# If you downloaded the example directly:
node integrations.mjs timeline UTC
```

It uses `FLARE_URL` and `FLARE_TOKEN`, defaults to UTC, and prints the timeline JSON. Use the [timeline window example](./files#browse-the-whole-file-timeline) to fetch a small page from a particular calendar bucket with the returned upload-time ceiling. Existing page-based integrations continue to work.

## Refresh a selected set of files

**Scope:** `files:read` · Account permission: **`files.read`**

Pass IDs from a previous file-list response to refresh their metadata, including files outside your current library viewport:

```sh
node examples/integrations.mjs files "$FLARE_FILE_ID_1" "$FLARE_FILE_ID_2"
# If you downloaded the example directly:
node integrations.mjs files "$FLARE_FILE_ID_1" "$FLARE_FILE_ID_2"
```

The client accepts 1–100 distinct IDs and requests `limit=100` without search, folder, tag, or snapshot filters. Match the returned rows by ID; their order follows the API's normal sort. Deleted and unowned files are omitted. Confirm that every expected ID is present before acting on the selection, and handle later operation failures because this read does not lock files. [Selected-ID filter contract](./files#list-and-search-files).

## Page through your library

**Scope:** `files:read`

This script emits one JSON record per file, with the list endpoint's MiB size converted into bytes. Save as `list-files.mjs`.

```js
const { FLARE_URL, FLARE_TOKEN } = process.env
if (!FLARE_URL || !FLARE_TOKEN) {
  throw new Error('Set FLARE_URL and FLARE_TOKEN')
}

const seen = new Set()
for (let page = 1; ; page++) {
  const url = new URL('/api/files', FLARE_URL)
  url.searchParams.set('page', String(page))
  url.searchParams.set('limit', '100')
  url.searchParams.set('sortBy', 'oldest')
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${FLARE_TOKEN}` },
  })
  if (!response.ok) {
    throw new Error(
      `Listing failed (${response.status}): ${await response.text()}`
    )
  }
  const result = await response.json()
  for (const file of result.data) {
    if (seen.has(file.id)) continue
    seen.add(file.id)
    console.log(
      JSON.stringify({
        id: file.id,
        name: file.name,
        sizeBytes: Math.round(file.size * 1024 * 1024),
        uploadedAt: file.uploadedAt,
      })
    )
  }
  if (page >= result.pagination.pageCount) break
}
```

```sh
node list-files.mjs > flare-files.jsonl
```

This is a metadata export, not a backup of file bytes. The API uses offset pagination, so simultaneous additions/deletions can change the list during traversal. The small duplicate guard helps with repeated records, but cannot create a database snapshot. Run reconciliation when the library is quiet if you need a stable comparison.

## Upload a file in parts

**Scope:** `files:upload`

This complete example uses Flare's authenticated part endpoint, so the same client works with local and S3 storage. It keeps only a 5 MiB part in memory at a time and uses the unwrapped dedicated completion response. Save as `chunk-upload.mjs`.

```js
import { open } from 'node:fs/promises'
import { basename } from 'node:path'

const { FLARE_URL, FLARE_TOKEN } = process.env
const [filePath, mimeType] = process.argv.slice(2)
if (!FLARE_URL || !FLARE_TOKEN || !filePath || !mimeType) {
  throw new Error(
    'Set FLARE_URL and FLARE_TOKEN; usage: node chunk-upload.mjs FILE MIME_TYPE'
  )
}

async function request(path, options = {}) {
  const response = await fetch(new URL(path, FLARE_URL), {
    ...options,
    headers: {
      ...options.headers,
      Authorization: `Bearer ${FLARE_TOKEN}`,
    },
  })
  if (!response.ok) {
    throw new Error(
      `Request failed (${response.status}): ${await response.text()}`
    )
  }
  return response.json()
}

const file = await open(filePath, 'r')
try {
  const { size } = await file.stat()
  if (size === 0) throw new Error('Use a nonempty file for chunked uploads')
  const chunkSize = 5 * 1024 * 1024
  if (Math.ceil(size / chunkSize) > 10000) {
    throw new Error('This example is limited to 10,000 parts')
  }
  const {
    data: { uploadId },
  } = await request('/api/files/chunks', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ filename: basename(filePath), mimeType, size }),
  })

  const parts = []
  for (let offset = 0, part = 1; offset < size; part++) {
    const buffer = Buffer.alloc(Math.min(chunkSize, size - offset))
    let filled = 0
    while (filled < buffer.length) {
      const { bytesRead } = await file.read(
        buffer,
        filled,
        buffer.length - filled,
        offset + filled
      )
      if (bytesRead === 0)
        throw new Error('The source file changed while uploading')
      filled += bytesRead
    }
    const {
      data: { etag },
    } = await request(`/api/files/chunks/${uploadId}/part/${part}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: buffer,
    })
    parts.push({ PartNumber: part, ETag: etag })
    offset += buffer.length
  }

  const result = await request(`/api/files/chunks/${uploadId}/complete`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ parts }),
  })
  console.log(result.pageUrl)
} finally {
  await file.close()
}
```

```sh
node chunk-upload.mjs ./archive.zip application/zip
```

Provide the file's real MIME type and keep the source file unchanged during upload. The example stops on an error. A production client can persist `uploadId`, part numbers, and ETags, then retry failed parts while the session remains valid. Do not restart a successful ordinary multipart upload automatically: unlike chunk completion, it has no duplicate-prevention key.

## Make a short link in an automation

**Scope:** `urls:write`

Save as `shorten.mjs`. This constructs JSON safely even when the destination contains quotes or query parameters.

```js
const { FLARE_URL, FLARE_TOKEN } = process.env
const destination = process.argv[2]
if (!FLARE_URL || !FLARE_TOKEN || !destination) {
  throw new Error('Set FLARE_URL and FLARE_TOKEN; usage: node shorten.mjs URL')
}
const response = await fetch(new URL('/api/urls', FLARE_URL), {
  method: 'POST',
  headers: {
    Authorization: `Bearer ${FLARE_TOKEN}`,
    'Content-Type': 'application/json',
  },
  body: JSON.stringify({ url: destination }),
})
if (!response.ok)
  throw new Error(`HTTP ${response.status}: ${await response.text()}`)
const { data } = await response.json()
console.log(new URL(`/u/${data.shortCode}`, FLARE_URL).href)
```

```sh
node shorten.mjs 'https://example.com/a/long/path?source=release'
```

## Receive a signed webhook

**Credential:** the webhook's `whsec_…` signing secret, not an API token

Set `FLARE_WEBHOOK_SECRET` in the environment and run the downloaded [receiver example](/integrations.mjs):

```sh
node integrations.mjs receive
```

The receiver listens on port 8787 at `/webhook`. Configure your reverse proxy so Flare can reach the final HTTPS URL without a redirect, then send a test from **Profile → Integrations**. The example logs the filename after authenticating the payload and returns `204`.

The receiver's in-memory duplicate cache is intentionally simple. For durable actions, persist accepted event IDs and queue your work in a database transaction. Review [signature verification](./webhooks#verify-each-delivery), [retry behavior](./webhooks#retries-and-delivery-states), and the [event schema](/file-ready-event.schema.json) before deploying it.

## Pick a token for the job

| Connection                | Suggested permissions     | Optional upload settings                      |
| ------------------------- | ------------------------- | --------------------------------------------- |
| Screenshot uploader       | `files:upload`            | Your screenshots sharing policy and folder    |
| CI artifact publisher     | `files:upload`            | Expiring private artifacts in a builds folder |
| Library metadata reporter | `files:read`              | None                                          |
| Link creation bot         | `urls:write`              | None                                          |
| Link management tool      | `urls:read`, `urls:write` | None                                          |

Give a token upload settings when a tool should always upload the same way: choose a profile to follow it as it changes, or settings of the token's own for this one tool. For ShareX, iTake, Flameshot, Spectacle, or a Bash script, **New connection** creates the token and downloads the tool's file in one step. Use separate tokens for unrelated jobs so revoking a retired machine does not interrupt active services.

## Exercise delegated administration

Role and account writes require a browser session and are outside named-token recipes. For a runnable example that creates, assigns, verifies, and removes a demonstration role on a disposable instance, use the [session contract walkthrough](./roles#run-a-request-against-a-disposable-instance).
