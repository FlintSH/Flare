---
title: Archive API contracts
description: Browse a shared archive and read its entries without downloading the whole file.
---

# Archive API contracts

An [archive](/guide/archives) shared on Flare can be listed and read entry by entry over HTTP. These routes follow the file's ordinary visibility and password rules, so an unprotected public archive needs no sign-in. They are not part of the [named-token OpenAPI document](/openapi.json): named tokens and legacy upload credentials don't work on them.

Extracting and creating archives needs a browser session, or an AI agent connected to the [MCP server](./mcp#archives-and-the-account-export).

Sizes, `totalBytes`, and `archiveBytes` are **bytes**, unlike `size` in the file list, which is MiB. JSON answers use the usual `{ "success": true, "data": ... }` envelope and entries are binary. Both send `Cache-Control: private, no-store`. Entries are attachments of type `application/octet-stream` unless the request asks for `disposition=inline` and Flare detects an image, video, or audio file it can show from the entry's own bytes. HTML, SVG, PDF, and other active documents are always attachments.

## Share-page routes

| Method and path                            | Body                                                                                                                                                 | Successful response             |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| `POST /api/files/{id}/archive/share`       | JSON `{ "password": "FILE_PASSWORD" }`, or `{}` for an unprotected file; optional `progress` and `after`                                             | JSON listing, or `202` progress |
| `GET /api/files/{id}/archive/share/entry`  | `path` or `entry` query parameter; optional `disposition=inline` and `Range` header. Access from the session, public visibility, or an unlock cookie | Entry bytes                     |
| `POST /api/files/{id}/archive/share/entry` | JSON or URL-encoded form `{ "path": "project/readme.txt", "password": "FILE_PASSWORD" }`; omit `password` for an unprotected file                    | Entry bytes as an attachment    |

All shared routes reject any `Authorization` header, even alongside a valid cookie, and require a same-origin request; a browser's `Sec-Fetch-Site: cross-site` request is refused, so other sites cannot embed shared entries. Passwords belong in a request body, never in an archive URL or query string. Shared request bodies have the same **16 KiB** limit. `password` is an optional string of at most 1,024 characters; `null` and unknown fields return `400`. An empty string passes structural validation but cannot unlock a file requiring a password. `progress` is an optional boolean and `after` an optional non-negative integer, as for the owner listing. A POSTed `path` is required for an entry and must contain 1–4,096 characters matching a listed file path. URL-encoded entry forms reject duplicate or unknown fields. The form variant allows a browser to download an attachment without first buffering the complete entry in JavaScript.

When a listing request verifies a visitor's file password, the response also sets an **unlock cookie** named `flare_archive_unlock`. It is `HttpOnly`, `SameSite=Strict`, `Secure` when `NEXTAUTH_URL` uses HTTPS, scoped to `Path=/api/files/{id}/archive/share`, and expires after **one hour**. It is an HMAC over the file ID, the file's current password hash, and the expiry, keyed from `NEXTAUTH_SECRET`. The cookie holds only the expiry and that HMAC, never the password or its hash; the stored hash serves only as a version, so the cookie stops matching when the password changes. A later shared request without a `password` field can use it in place of the password: `GET .../share/entry` for image, video, and audio elements and download links, which cannot carry a body. It satisfies only the password check; private visibility and every other rule still apply. Using the cookie never renews it; only another submitted password issues a new one. The share page repeats its listing request with the in-memory password every 45 minutes while it stays open. Changing or removing the file's password invalidates it immediately. Owner and moderator sessions do not need it. Without a `NEXTAUTH_SECRET` of at least 32 characters, unlocks use a per-process random key and stop working after a restart or on another replica.

Shared requests pass the header/origin and IP-rate checks first. Body reading then has its own **five-second deadline** and a separate limit of **32 pending body reads per application process**, shared across the POST routes. A stalled body returns `408`; a full body-read pool returns `429` with `Retry-After: 5`. Every completion, failure, or cancellation releases that body-read slot. The body is parsed and validated, and file access authorized, **before** any archive data is read. Incomplete, malformed, or unauthorized requests therefore never start reading an archive.

The file's current [sharing rules](/guide/sharing#choose-who-can-open-a-file) determine access: an unprotected public file is readable anonymously; a protected public file needs its password or a current unlock cookie; a private file requires an eligible owner session with `files.read` or a session with `content.read`. Owners and content moderators bypass file-password prompts under those same rules. Signing in as an unrelated account or presenting a file password does not override private visibility.

Every request checks access before reading. When a request had to read the archive's file list first, rather than finding it already in memory, access, the source record, and its password are checked again before the listing or entry is returned. A `202` progress response checks the same rules with ordinary database reads, so polling never waits behind role or file changes; the finished listing and every entry read check them again while holding the same locks those changes use. A removed or newly private source can return `404`; a changed visitor password returns `401`; changed source identity, name, content path, MIME type, or recorded storage target returns `409`. If a session or role loses its bypass, ordinary visitor rules apply: an unprotected public file can still be read, but a private/protected one requires the corresponding current access. A previous successful listing is not an access grant for later downloads. The normal expiry worker still controls scheduled expiration. A disabled folder share or moved folder member blocks that folder entrypoint, but does not revoke the independent canonical URL of a file that remains public.

These routes do not extract into an account, publish new files, or change the archive. Shared listings allow **120 requests per IP per minute** and shared entry reads **600 requests per IP per minute** in each application process, so polling a slow listing never uses the budget that image loads and video seeking need.

## Listings and entry reads

A listing reads only the archive's index, never every member. For a ZIP that is the central directory at the end of the file. A TAR is listed by reading each member's header and skipping its data. A TAR.GZ or GZIP has to be decompressed once from the start; during that pass Flare records byte-aligned resume points in the compressed stream, plus the start of each later member in a file made of several GZIP members, so later entry reads start near the requested data. Finished listings stay in an in-memory cache of about **128 MiB** per process, with their encoded response kept for repeat visits. Concurrent requests for the same archive share one read. A listing that fails returns the same error for the next 30 seconds without reading the archive again.

Without `progress`, a listing request waits until the listing is complete. With `progress=1` (or `"progress": true` in a shared body), Flare waits up to 750 ms and then, if the archive is still being read (typically a large TAR, TAR.GZ, or GZIP), returns **`202 Accepted`** with `Retry-After: 1` and a progress object. Poll again with `after` set to the number of entries already received; each response returns only entries after that cursor, in archive order. The final `200` response completes the listing in the same way. An unfinished read that nobody polls for 30 seconds is stopped.

```json
{
  "success": true,
  "data": {
    "status": "indexing",
    "format": "tar.gz",
    "archiveBytes": 352935936,
    "bytesRead": 117440512,
    "entries": [
      { "path": "frames/batch-001.log", "type": "file", "size": 5488890 }
    ],
    "entriesFound": 17
  }
}
```

An entry is selected by `path`, its exact listed path, or by `entry`, its zero-based position in the listing's `entries` array. The browser uses positions so that member names stay out of URLs; positions are stable for a stored archive. A position that is a directory or out of range returns `404`. A repeated path refers to its last copy.

Entry reads honor one `Range: bytes=start-end` (or `bytes=start-` and `bytes=-suffix`) with **`206 Partial Content`** and `Content-Range`. An unsatisfiable range returns `416` with `Content-Range: bytes */SIZE`; multiple ranges are ignored and the whole entry is sent. Stored ZIP and plain TAR entries are read directly at the requested offset. Deflated ZIP entries are decompressed from the entry's start, and TAR.GZ or GZIP entries from the nearest resume point. Flare decompresses and discards at most **1 GiB** to reach a requested position: a `Range` that starts deeper than that is ignored and the whole entry is sent with `200`. An entry that starts more than 1 GiB past the nearest resume point returns `413`. Common compressors leave resume points much closer together than that, and a range that crosses into a later GZIP member continues from that member's start, so this takes an unusual or crafted file. Download the whole archive to open such an entry. When a request covers a whole ZIP entry, its CRC-32 and size are verified before the last bytes are sent. Responses of up to 8 MiB are verified before any header, so damage returns `400` with an `error` message; a longer response stops before its final bytes, and so does a shorter one Flare streams because the server is busy or the archive is slow to read. A partial range can't be verified.

Requesting an entry listed with an `issue` returns `415` with an explanation instead of its contents. `HEAD` returns the same headers without sending the entry. With `disposition=inline`, both `GET` and `HEAD` first read up to 4,100 bytes of the entry to detect whether it is an image, video, or audio file the browser may display. Preparing a response (opening storage, detecting the media type, and reading responses of up to 8 MiB) must finish within 60 seconds or the request fails with `504`. After that, a streamed response that sends nothing for 60 seconds, because its body isn't read or storage stopped sending data, is closed and frees its slot; media players request the next range when they resume. Decompressing toward a requested position counts as activity.

## Browse a shared archive

Run this on the Flare origin with an accessible archive ID. Use `{}` for an unprotected public archive; for a protected public file, replace the example body with `{ password: 'FILE_PASSWORD' }` using the password provided by its owner:

```js
const sharedArchiveId = 'SHARED_ARCHIVE_FILE_ID'
const sharedResponse = await fetch(
  `/api/files/${encodeURIComponent(sharedArchiveId)}/archive/share`,
  {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  }
)
const sharedResult = await sharedResponse.json()
if (!sharedResponse.ok)
  throw new Error(sharedResult.error || 'Shared archive is unavailable')
console.log(sharedResult.data)
```

For an unprotected public archive, or after a listing request has set the unlock cookie, link to `GET /api/files/{id}/archive/share/entry?entry=POSITION` (or `?path=` with the encoded path). Without a cookie, submit the exact listed path in a POST form instead. Add a `password` field only when required. Use an existing in-memory value from the password form; do not put it in local storage or the URL:

```js
const form = document.createElement('form')
form.method = 'POST'
form.target = '_blank'
form.rel = 'noopener'
form.action = `/api/files/${encodeURIComponent(sharedArchiveId)}/archive/share/entry`
const entryPath = document.createElement('input')
entryPath.type = 'hidden'
entryPath.name = 'path'
entryPath.value = 'project/readme.txt'
form.append(entryPath)
document.body.append(form)
form.submit()
form.remove()
```

Example response:

```json
{
  "success": true,
  "data": {
    "format": "zip",
    "entries": [
      { "path": "project", "type": "directory", "size": 0 },
      { "path": "project/readme.txt", "type": "file", "size": 42 },
      {
        "path": "project/secret.txt",
        "type": "file",
        "size": 9,
        "issue": "encrypted"
      }
    ],
    "fileCount": 2,
    "totalBytes": 51,
    "archiveBytes": 512,
    "entryCount": 3,
    "truncated": null,
    "extraction": {
      "available": false,
      "reason": "Extract all isn’t available because it contains encrypted files. You can still preview and download individual files."
    }
  }
}
```

The listing contains files and directories in archive order. Parent folders that have no entry of their own are not listed; clients infer them from paths. It does not create file records or make entries independently public.

| Field                     | Meaning                                                                                                                                                                                                                                                                                                                                          |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `entries[].issue`         | Present when the entry is listed but can't be read: `encrypted`, `compression` (an unsupported ZIP method), `link`, `special` (device, FIFO, or other non-file entry), `unsafe-path` (absolute or escaping the archive), `sparse`, `damaged`, or `incomplete` (a GZIP whose listing stopped before the end of its file, so its size is unknown). |
| `fileCount`, `totalBytes` | Files and their uncompressed bytes among the listed entries.                                                                                                                                                                                                                                                                                     |
| `archiveBytes`            | The compressed archive's size.                                                                                                                                                                                                                                                                                                                   |
| `entryCount`              | Entries the archive declares, or the number listed when it doesn't declare a count. A ZIP can declare more entries than are listed.                                                                                                                                                                                                              |
| `truncated`               | `null` for a complete listing. `entries`: the 100,000-entry limit. `time`: the listing time limit. `size`: the ZIP central-directory, uncompressed-data, or per-listing memory limit. `damaged`: the archive ended early or is damaged after the listed entries.                                                                                 |
| `extraction`              | Whether **Extract all** is expected to succeed: `{ "available": true }`, or `false` with a `reason`. Extraction requests still validate everything themselves.                                                                                                                                                                                   |

Paths use forward slashes without a leading `./`. Control and formatting characters in names are shown as U+FFFD. Names in ZIP entries without the UTF-8 flag are read as UTF-8 when valid, otherwise as code page 437, and Info-ZIP Unicode path fields are honored.

## Limits

Browsing accepts ZIP (stored and deflated members, ZIP64, and archives with a prepended self-extractor), ustar, PAX, and GNU TAR, TAR.GZ/TGZ, and GZIP, including concatenated GZIP members. RAR, 7z, and split archives are unsupported. Encrypted entries, links, special files, sparse files, unsafe paths, and unsupported compression are listed with an `issue` rather than rejecting the archive.

Browsing limits are: 100,000 listed entries; an estimated 64 MiB of server memory per listing, including its encoded response; a 64 MiB ZIP central directory; 2 minutes to list a TAR, TAR.GZ, or GZIP, and 64 GiB of uncompressed data for a TAR.GZ or GZIP; and 4,096 characters per entry path. Exceeding them produces a `truncated` listing rather than an error. There is no archive-size limit for browsing beyond what the instance accepted as an upload.

Per application process, and not distributed across replicas:

| Work                           | Limit                                                                                |
| ------------------------------ | ------------------------------------------------------------------------------------ |
| Reading archive file lists     | 2 at once; up to 32 more archives wait in a queue, after which requests return `429` |
| Unfinished file lists started  | 4 per IP address                                                                     |
| Entry responses being streamed | 64 at once, and 8 per IP address                                                     |
| Shared listing requests        | 120 per IP per minute                                                                |
| Shared entry requests          | 600 per IP per minute                                                                |
| Pending shared request bodies  | 32, each read within five seconds                                                    |

A full queue, too many unfinished listings started by one IP address, too many open entry responses, or a full body-read pool returns `429` with `Retry-After: 5`; the per-IP shared limits return `429` with `Retry-After: 60`. Opening an archive whose listing is already being read joins that read and counts against neither listing limit.

## Errors

| Status | Meaning and recovery                                                                                                                                                                                                                                                                             |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `202`  | A `progress` listing is still being read. Poll again with `after` after `Retry-After` seconds.                                                                                                                                                                                                   |
| `400`  | Invalid fields or entry selectors, an archive whose structure can't be read, or a damaged entry that failed integrity verification. Correct the input or download the archive.                                                                                                                   |
| `401`  | Any `Authorization` header, or a missing/invalid file password or expired unlock cookie. Omit bearer credentials, or re-enter the current file password.                                                                                                                                         |
| `403`  | Cross-origin request.                                                                                                                                                                                                                                                                            |
| `404`  | The file or entry is unavailable, or the file is private.                                                                                                                                                                                                                                        |
| `408`  | Request cancelled, or reading its body took more than five seconds.                                                                                                                                                                                                                              |
| `409`  | The archive changed while it was read, or its recorded storage target is unavailable.                                                                                                                                                                                                            |
| `413`  | The request body exceeds 16 KiB, or an entry starts more than 1 GiB of decompressed data past the nearest resume point. Download the whole archive to open that entry.                                                                                                                           |
| `415`  | Unsupported archive format, an entry listed with an `issue` (encrypted, unsupported compression, link, special, sparse, unsafe path, damaged, or incomplete), unsupported extraction compression, or an unsupported request content type. Only shared entry POSTs also accept URL-encoded forms. |
| `416`  | The `Range` starts at or beyond the end of the entry. Request a range inside its size.                                                                                                                                                                                                           |
| `429`  | One of the limits above. Honor `Retry-After`: 5 seconds for capacity, 60 seconds for the per-minute IP limits.                                                                                                                                                                                   |
| `500`  | Storage or processing failure. Inspect instance logs before repeating the operation.                                                                                                                                                                                                             |
| `504`  | Preparing an entry response took more than 60 seconds, storage sent no data for 60 seconds while a listing was read, or a listing read stalled past its deadline. Retry; check storage health if it repeats.                                                                                     |
