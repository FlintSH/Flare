---
title: Files API
description: How to upload files over HTTP without saving one twice, page through your file list, and open the files in it.
---

# Files API

You need an [API token](./) with `files:upload` to upload files, and with `files:read` to list them. The [OpenAPI document](/openapi.json) has the fields and responses of every call that takes a token.

## Upload a file

```sh
curl --fail-with-body \
  -H "Authorization: Bearer $FLARE_TOKEN" \
  -F 'visibility=PRIVATE' \
  -F 'file=@./report.pdf' \
  "$FLARE_URL/api/files"
```

You get the file's links back:

```json
{
  "success": true,
  "data": {
    "id": "cm_example",
    "url": "https://files.example.com/abc123/report.pdf",
    "pageUrl": "https://files.example.com/abc123/report.pdf",
    "rawUrl": "https://files.example.com/api/files/abc123/report.pdf",
    "downloadUrl": "https://files.example.com/api/files/cm_example/download",
    "copyText": "https://files.example.com/abc123/report.pdf",
    "name": "report.pdf",
    "size": 204800,
    "type": "application/pdf"
  }
}
```

Without `visibility=PRIVATE`, the file gets the visibility from your [Default upload settings](../guide/uploading#upload-settings-and-profiles). On a new account, that's public, and anyone with the link can open it. If your token has [a profile or settings of its own](./#bind-uploads-to-a-profile), those count instead. A typo in `visibility` also gets you a `200` and a public file: Flare ignores form fields it doesn't know.

The link to share is `pageUrl`. Don't build it from the file's name. Flare rewrites the name for the link and adds a suffix if it's taken, so your link could open an older file.

You can also set:

| You want                    | You send                                                                      |
| --------------------------- | ----------------------------------------------------------------------------- |
| A password                  | `password`                                                                    |
| Tags                        | `tagIds` as a JSON array: `-F 'tagIds=["TAG_ID"]'`                            |
| A folder                    | The folder's ID in an `X-Upload-Folder` header                                |
| The file deleted later      | `expiration` with `HOUR`, `DAY`, `WEEK` or `MONTH`, and `expiryAction=DELETE` |
| The file made private later | `expiration` as above, and `expiryAction=SET_PRIVATE`                         |

To find an ID, open the folder in **Files** or filter by the tag. It's in the address, after `folder=` or `tag=`.

You can't delete files over this API, so give temporary ones an `expiration` right away.

If you don't know a file's type, send `application/octet-stream`. Flare recognizes most images, videos, archives and PDFs by itself. Text and SVG need a type from you, as in `-F 'file=@./server.log;type=text/plain'`, or browsers will download `rawUrl` instead of showing it.

Files can be up to 100 MB, unless an administrator has [changed the limit](../hosting/storage#limits-and-quotas).

## When an upload is cut off

Before you send `POST /api/files` a second time, find out what became of the first. Flare can't tell that it's the same file and would save it twice. Uploads [in parts](#upload-a-large-file-in-parts) don't have this problem, and they work for small files too.

Set your client's timeout to three minutes after the last byte. The response can take more than two while your account is busy with other uploads or an archive.

| What happened                                                                          | What to do                                                                                                                                                                                               |
| -------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The connection broke while you were sending                                            | Send it again. Nothing was saved.                                                                                                                                                                        |
| You sent everything, then got no answer or any `5xx` except a `503` with `Retry-After` | Wait three minutes, then look for the file. Flare may still be saving it.                                                                                                                                |
| `429`, or `503` with `Retry-After`                                                     | Send it again after `Retry-After` seconds.                                                                                                                                                               |
| `413` with an `error` in JSON                                                          | The file is over the size limit or your quota.                                                                                                                                                           |
| `413` without one                                                                      | A proxy allows less per request. Send the file in parts. If they get a `413` too, make them smaller (5 MiB at least) or [raise the proxy's limit](../hosting/reverse-proxy#upload-size-and-time-limits). |

To look for the file, search for its name (with `files:read`). It's your upload if `name` is the same and `uploadedAt` is after you started.

```sh
curl --fail-with-body --get \
  -H "Authorization: Bearer $FLARE_TOKEN" \
  --data-urlencode 'search=report.pdf' \
  "$FLARE_URL/api/files"
```

## Upload a large file in parts

If one of these requests gets a `5xx` or no answer, you can repeat it and still get only one file.

1. Start the upload. If the file is empty, too large or over your quota, you get an error before you send any of it. To put it in a folder, add `folderId`.

   ```sh
   curl --fail-with-body \
     -H "Authorization: Bearer $FLARE_TOKEN" \
     -H 'Content-Type: application/json' \
     --data @- "$FLARE_URL/api/files/chunks" <<EOF
   {
     "filename": "backup.zip",
     "mimeType": "application/zip",
     "size": $(wc -c < backup.zip),
     "partSize": 10485760,
     "visibility": "PRIVATE"
   }
   EOF
   ```

   Make all parts the same size, between 5 and 64 MiB. Only the last one can be shorter. On S3, smaller parts go through, and then you get a `500` every time you try to finish.

2. Set `UPLOAD_ID` to the `data.uploadId` from the response. Send each part as the raw body of a `PUT`, in any order or several at once.

   ```sh
   split -b 10m backup.zip part.
   curl --fail-with-body -T part.aa \
     -H "Authorization: Bearer $FLARE_TOKEN" \
     "$FLARE_URL/api/files/chunks/$UPLOAD_ID/part/1"
   ```

   The next one, `part.ab`, goes to `/part/2`.

3. To finish, send the number of every part and the exact `data.etag` you got for it. This command gets both from Flare, which also helps if finishing keeps failing with a `5xx`.

   ```sh
   curl -H "Authorization: Bearer $FLARE_TOKEN" "$FLARE_URL/api/files/chunks/$UPLOAD_ID" |
     jq '{parts: [.data.parts[] | {PartNumber, ETag}]}' |
     curl --fail-with-body \
       -H "Authorization: Bearer $FLARE_TOKEN" \
       -H 'Content-Type: application/json' \
       --data @- \
       "$FLARE_URL/api/files/chunks/$UPLOAD_ID/complete"
   ```

   You get the file's links, this time without `data` around them. An `expiration` counts from step 1, unless you send it again here.

If your client was interrupted, `GET /api/files/chunks/{uploadId}` tells you how far it got:

| You get            | What to do                                                                                                                                                                                                                               |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `completed: true`  | The file is saved. Its links are in `file`.                                                                                                                                                                                              |
| `completed: false` | Send what's missing from `parts`. For a part that's there, compare the `sha256` with that of the same bytes in your file. If they differ or the part has none, send it again. On local storage a matching `ETag` only proves the length. |
| `404`              | The upload is gone. That happens 24 hours after its last request, or when an update replaces Flare's container. If you had already asked Flare to finish, look for the file's name before you start again.                               |

If finishing gives you a `4xx` other than `404`, `GET` the upload. If it's still there, fix the request and finish again. If it's gone, Flare has refused the file. It only checks at the end whether the type fits, and whether your role may use the tags, the expiration and the folder you named.

If `data.storageProvider` was `s3` in step 1, you can send the parts straight to the bucket. `GET /api/files/chunks/{uploadId}/part/{n}` gives you a `data.url` that takes a `PUT` for one hour. Never send your Flare token there. Save the `ETag` header of every response: these parts have no `sha256`, and after a break you compare the `ETag`s in `parts` with yours. A web page also needs [CORS on the bucket](../hosting/storage#let-browsers-upload-straight-to-the-bucket).

## List your files

```sh
curl --fail-with-body --get \
  -H "Authorization: Bearer $FLARE_TOKEN" \
  -d sortBy=oldest -d limit=100 -d page=1 \
  "$FLARE_URL/api/files"
```

Raise `page` until you reach `pagination.pageCount`. A page has up to 100 files (24 without `limit`).

With the oldest files first, whatever you upload while you're reading lands at the end. If a file is deleted in the meantime, the rest move up and you can miss one. To pick up where you left off, send the last `uploadedAt` as `dateFrom`. You'll get that file once more.

The list includes your private files. For a public gallery, send `visibility=public` and skip files whose `hasPassword` is `true`.

To look up certain files, send up to 100 IDs in `ids`, separated by commas, with `limit=100`. Deleted files are missing from the response, without an error.

`size` is in MiB here, but in bytes when you upload.

## Open a file

The list has no links. Build them from a file's `id` and `urlPath`, and percent-encode the name in that path: files from old versions can have spaces or a `#` in it.

| Address                                     | What you get                                                                                                                                                                                                                                       |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `$FLARE_URL{urlPath}`                       | The share page (`pageUrl`)                                                                                                                                                                                                                         |
| `$FLARE_URL/api/files{urlPath}`             | The file (`rawUrl`)                                                                                                                                                                                                                                |
| `$FLARE_URL/api/files/{id}/download`        | The file as a download (`downloadUrl`)                                                                                                                                                                                                             |
| `$FLARE_URL{urlPath}/media`                 | The file for a player on another site                                                                                                                                                                                                              |
| `$FLARE_URL/api/files/{id}/thumbnail?w=384` | A WebP preview of an image or video. `w` is rounded up to 256, 384, 640, 828, 1080 or 1920. Of the images, only JPEG, PNG, WebP and AVIF up to 32 MiB are converted, and no animated ones. The rest come back as they are, so check `Content-Type` |
| `$FLARE_URL/api/files/{id}/ocr`             | The `text` in an image. After a `202`, `429` or `503`, ask again in `Retry-After` seconds. If reading failed, you get a `200` with `success: false`                                                                                                |

The download and `/media` can redirect, so `curl` needs `-L`.

None of these addresses takes your token. Your script gets a `404` for a private file, even one of your own. The [MCP server](./mcp#files-in-and-out) can give you a download link for it.

For a file with a password, `POST` the password to the download address as JSON: `{"password":"..."}`. Don't put it in the address itself, or it ends up in browser history and server logs.

## Read one file from a shared archive

You can list what's in a public ZIP, TAR, TAR.GZ or GZIP and read a single entry without downloading the rest.

```sh
curl --fail-with-body "$FLARE_URL/api/files/$FILE_ID/archive/share" \
  -H 'Content-Type: application/json' --data '{}'

curl --fail-with-body "$FLARE_URL/api/files/$FILE_ID/archive/share/entry" \
  -H 'Content-Type: application/json' \
  --data '{"path":"project/readme.txt"}' --output readme.txt
```

You get a `404` for a private archive, and a `401` if you send your token. If the archive has a password, add `"password"` to both bodies. A web app on another site can't make these calls, not even [one you've allowed](./#call-flare-from-a-web-app).

A large TAR, TAR.GZ or GZIP can take two minutes to list. With `"progress": true` you get a `202` until the list is ready. Ask again after `Retry-After` seconds. If `truncated` isn't `null` in the list, entries can be missing ([limits](../guide/library#archives)).

If a download from a ZIP breaks off, start over: Flare only checks an entry for damage if you get it in one go. A damaged one gives you a `400` or breaks off every time.

From the other formats, you can get just the rest. If you have 1,000 bytes, add `-H 'Range: bytes=1000-' -w '%{http_code}'` (`curl -r` does nothing here), save the rest to another file and append it if you see `206`.
