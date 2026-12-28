---
title: Files API
description: How to upload files over HTTP without saving one twice, page through your file list, and open what's in it.
---

# Files API

You need an [API token](./) with `files:upload` to upload, and with `files:read` to list files. The [OpenAPI document](/openapi.json) has the fields and answers of every call that takes one.

## Upload a file

```sh
curl --fail-with-body \
  -H "Authorization: Bearer $FLARE_TOKEN" \
  -F 'visibility=PRIVATE' \
  -F 'file=@./report.pdf' \
  "$FLARE_URL/api/files"
```

Flare answers with the file's links:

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

This file is private. Without `visibility=PRIVATE` anyone with the link can open it, unless your token, [its profile](./#bind-uploads-to-a-profile) or your [Default](../guide/uploading#upload-settings-and-profiles) says otherwise. Flare ignores a misspelled field here, so with `visiblity=PRIVATE` you get a `200` and a public file. Uploads [in parts](#upload-a-large-file-in-parts) answer the same typo with `400`.

The link to share is `pageUrl`, and `| jq -r .data.pageUrl` after the command prints only that. If you build it from the file name, it can open an older file, because Flare rewrites names and adds a suffix to one that's taken.

You can also send a `password`, `tagIds` as a JSON array (`-F 'tagIds=["TAG_ID"]'`) or an `expiration` of `HOUR`, `DAY`, `WEEK` or `MONTH`. Flare then deletes the file, or only makes it private if you add `expiryAction=SET_PRIVATE` or your Default says so. Temporary files need an expiration, because you can't delete them over this API.

A folder's ID goes into an `X-Upload-Folder` header, because Flare picks the folder before it reads the form. It's the `folder=` value in the address when the folder is open in **Files**, and a tag's ID is the `tag=` value when you filter by the tag.

If the file's first bytes contradict the type you send, like a PDF sent as `image/png`, you get a `400`. When you don't know the type, send `application/octet-stream`, and Flare recognizes most images, videos, archives and PDFs. Name the type of text and SVG yourself, as in `-F 'file=@./server.log;type=text/plain'`, or browsers download `rawUrl` instead of showing it.

A file can have up to 100 MB unless an administrator [changed the limit](../hosting/storage#limits-and-quotas), and parts don't get around it. Flare's own upload page sends anything over 10 MiB in parts.

## When an upload is cut off

Only `POST /api/files` is risky to repeat, because Flare can't tell that it's the same file and saves it twice. You can send everything else on this page again.

| What happened                                                                        | What to do                                                                  |
| ------------------------------------------------------------------------------------ | --------------------------------------------------------------------------- |
| The connection broke while you were sending                                          | Nothing was saved. Send it again.                                           |
| You sent everything, then got no answer, a `500`, or a proxy's `502`, `504` or `524` | The file may still be saved. Wait three minutes, then look for it.          |
| `429`, or `503` with `Retry-After`                                                   | Wait that many seconds and send it again.                                   |
| `413` with an `error` in JSON                                                        | The file is over the size limit or your quota. Sending it again won't help. |
| `413` without one                                                                    | A proxy allows less per request. Send the file in parts.                    |
| Any other `4xx`                                                                      | Fix the request first.                                                      |

With `files:read` you can search for the name, even one with spaces. It's your upload if `name` is the same and `uploadedAt` is after you started.

```sh
curl --fail-with-body --get \
  -H "Authorization: Bearer $FLARE_TOKEN" \
  --data-urlencode 'search=report.pdf' \
  "$FLARE_URL/api/files"
```

After the last byte, the answer can take over two minutes while your account is busy with other uploads or an archive. Let your client wait three, because Flare can still save the file after it hangs up.

## Upload a large file in parts

This takes three steps: start, send the parts, finish. You can repeat the last two without getting a second copy, which makes parts the safer way for small files too. An empty file can't be sent like this.

1. Start the upload. Flare checks the size and your quota before you send a byte. The folder goes in here too, as `folderId`.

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

   Make all parts the same size, between 5 and 64 MiB, and only the last one shorter. On S3, Flare accepts smaller parts, but then finishing fails with a `500` every time.

2. Set `UPLOAD_ID` to the `data.uploadId` you got. Send each part as the raw body of a `PUT`, in any order or several at once.

   ```sh
   split -b 10m backup.zip part.
   curl --fail-with-body -T part.aa \
     -H "Authorization: Bearer $FLARE_TOKEN" \
     "$FLARE_URL/api/files/chunks/$UPLOAD_ID/part/1"
   ```

   `part.ab` goes to `/part/2`. Sending a number again replaces that part.

3. Finish with the number of every part and the exact `data.etag` you got for it. Flare lists both, and `jq` turns the list into the request.

   ```sh
   curl -H "Authorization: Bearer $FLARE_TOKEN" "$FLARE_URL/api/files/chunks/$UPLOAD_ID" |
     jq '{parts: [.data.parts[] | {PartNumber, ETag}]}' |
     curl --fail-with-body \
       -H "Authorization: Bearer $FLARE_TOKEN" \
       -H 'Content-Type: application/json' \
       --data @- \
       "$FLARE_URL/api/files/chunks/$UPLOAD_ID/complete"
   ```

   The links come back without `data` around them.

After a break, ask `GET /api/files/chunks/{uploadId}` how far you got:

- With `completed: true` the file is saved, and `file` has the links.
- Otherwise `parts` lists what arrived. Compare each `sha256` with the same bytes of your file, and send a part again when it's missing, differs or has no `sha256`. On local storage a matching `ETag` only proves the length.
- `404` means the upload is gone. That happens 24 hours after its last request, and when an update replaces Flare's container. If you had already asked Flare to finish, look for the file's name before you start again.

If finishing gives you no answer or a `5xx`, send the same request again. If that keeps happening, take the `ETag`s from the `parts` that `GET` lists. After a `4xx` other than `404`, `GET` the upload. If it's still there, fix the request and finish again. If you get a `404`, Flare has refused the file. Only at the end does it check the type, and whether your role may use the folder, tags or expiration.

An `expiration` counts from the start, unless you send it again when you finish.

On S3 you can send the parts straight to the bucket. `GET /api/files/chunks/{uploadId}/part/{n}` gives you a `data.url` that takes a `PUT` for one hour. Never send your Flare token there. Save the `ETag` header it answers with, because after a break there's no `sha256` to compare for these parts. A web page also needs [CORS on the bucket](../hosting/storage#let-browsers-upload-straight-to-the-bucket).

`DELETE /api/files/chunks/{uploadId}` drops an unfinished upload.

## List your files

```sh
curl --fail-with-body --get \
  -H "Authorization: Bearer $FLARE_TOKEN" \
  -d sortBy=oldest -d limit=100 -d page=1 \
  "$FLARE_URL/api/files"
```

Raise `page` until it reaches `pagination.pageCount`. A page has 24 files unless you send `limit`, and never more than 100.

With the oldest first, files that arrive while you read land at the end. When one is deleted meanwhile, the rest move up and you can miss a file. Read the list again if that matters. To pick up later, send the last `uploadedAt` as `dateFrom`, and that file comes again.

Private files are in the list too. If you build a public gallery from it, send `visibility=public` and skip files whose `hasPassword` is `true`. The `size` of a file is in MiB here, but in bytes when you upload. To look up certain files, send `limit=100` and up to 100 IDs in `ids`, separated by commas. Deleted files are missing from the answer without an error.

## Open a file

The list has no links. Build them from a file's `id` and `urlPath`. Percent-encode the name in that path, because files from old versions can have spaces or a `#` there.

| Address                                     | What you get                                                                                                                                                                                               |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `$FLARE_URL{urlPath}`                       | The share page (`pageUrl`)                                                                                                                                                                                 |
| `$FLARE_URL/api/files{urlPath}`             | The file (`rawUrl`)                                                                                                                                                                                        |
| `$FLARE_URL/api/files/{id}/download`        | The file to save (`downloadUrl`)                                                                                                                                                                           |
| `$FLARE_URL{urlPath}/media`                 | The file for a player on another site. On S3, video and audio get a freshly signed address each time                                                                                                       |
| `$FLARE_URL/api/files/{id}/thumbnail?w=384` | A WebP preview of an image or video, in the first width that's enough: 256, 384, 640, 828, 1080 or 1920. Of the images, Flare only converts JPEG, PNG, WebP and AVIF up to 32 MiB, so check `Content-Type` |
| `$FLARE_URL/api/files/{id}/ocr`             | The `text` in an image. After `202`, `429` or `503`, ask again in `Retry-After` seconds. A failed reading is a `200` with `success: false`                                                                 |

The download and `/media` addresses can redirect, so give `curl` the `-L` option.

None of them takes your token, so a private file answers `404` to your script too. The [MCP server](./mcp#files-in-and-out) gives you a download link for it. If a file has a password, `POST` `{"password":"..."}` as JSON to the download address. In the address itself, the password ends up in browser history and server logs.

## Read one file from a shared archive

With the `id` of a public ZIP, TAR, TAR.GZ or GZIP as `FILE_ID`, you can list it and read one entry without downloading the rest.

```sh
curl --fail-with-body "$FLARE_URL/api/files/$FILE_ID/archive/share" \
  -H 'Content-Type: application/json' --data '{}'

curl --fail-with-body "$FLARE_URL/api/files/$FILE_ID/archive/share/entry" \
  -H 'Content-Type: application/json' \
  --data '{"path":"project/readme.txt"}' --output readme.txt
```

Send no token, because any `Authorization` header gets `401` here. A web app on another site can't use these two addresses, not even [one you've allowed](./#call-flare-from-a-web-app). If the archive has a password, add `"password"` to both bodies. A private archive answers `404`.

A large TAR, TAR.GZ or GZIP can take two minutes to list. With `"progress": true` you get `202` until it's done, and ask again after `Retry-After` seconds. If `truncated` isn't `null`, entries can be missing from the list ([limits](../guide/library#archives)).

To continue a download, send the `Range` header with `-H`, because `curl -r` does nothing here, and check for `206` before you append. More than 1 GiB into a compressed entry, you can get `200` and the whole entry. A damaged ZIP entry can end early instead of giving an error, so compare its size with the list, which has bytes.
