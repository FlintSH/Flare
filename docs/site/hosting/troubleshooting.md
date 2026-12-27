---
description: Diagnose startup, upload, storage, authentication, email, appearance, and webhook problems with focused checks.
---

# Troubleshooting

Start with what fails: startup, sign-in, upload, opening an existing file, or a background integration. Note the time, request status, and whether it affects all users or one account. That narrows the useful logs and avoids changing unrelated settings.

## The container never becomes healthy

```sh
docker compose ps
docker compose logs --tail=150 flare
docker compose logs --tail=100 db
docker compose exec -T db pg_isready -U flare -d flare
```

The image's health check requests `/api/health` inside the container. Failed checks in the first 150 seconds don't count, which leaves time for the database wait, up to two minutes, and migrations: `docker compose ps` shows `health: starting` until a check succeeds, then `healthy`. Docker 25 and later checks every second until then, so the container is `healthy` within about a second of Flare answering; earlier versions check every 10 seconds. After those 150 seconds, three failed checks 10 seconds apart mark the container `unhealthy`.

The startup script waits for PostgreSQL and runs migrations. Check `DATABASE_URL` points to the database's network hostname (`db` in the documented Compose example, `postgres` in the repository's `docker-compose.yml`), not the app container's `localhost`. Check credentials, reachability, schema permissions, and database disk space.

Changing `POSTGRES_PASSWORD` in Compose does not change a password inside an already initialized PostgreSQL volume. Update the actual database account deliberately or restore the original correct environment value. Do not delete the volume to fix a password mismatch on a real instance.

If migrations failed, preserve the logs and take a database backup before corrective work. Do not substitute `prisma db push`, remove migrations, or reset the database to bypass an error.

The log names the migration and PostgreSQL's error. The database container's log has PostgreSQL's full message, for example with the name of a constraint. PostgreSQL undid that migration as a whole and keeps the ones before it. Each start now stops with `P3009` until you say what became of the migration. Fix the cause first, then mark it as undone and start Flare, which applies it again:

```sh
docker compose run --rm flare bun x prisma migrate resolve --rolled-back NAME
docker compose up -d
```

If you made the migration's changes by hand instead, use `--applied NAME`.

A container that was killed during a migration, by `docker kill`, the end of the stop timeout, or a lack of memory, shows only `P3009` at its next start. PostgreSQL may have finished that migration or undone it as a whole: look whether its changes are there, and use `--applied` if they are and `--rolled-back` if not.

`P1002` means that another container or command has been migrating the same database for more than 10 seconds. The container stops, and its restart policy tries again.

## The site loads, but settings or sign-in fail

Check that `NEXTAUTH_URL` exactly matches the public scheme, hostname, and port you use. Recreate the container after changing it. Your proxy must preserve the public host and protocol.

All replicas must use the same authentication secret. A secret regenerated on every deploy invalidates sessions and may also make authenticator, SMTP, and webhook secrets unreadable. Authenticator encryption always depends on `NEXTAUTH_SECRET`, even when email/webhooks use a dedicated key. If only appearance is broken, use [appearance recovery](/admin/appearance#recover-an-unusable-appearance).

## Couldn’t load this page

While Flare can't read its database, for example because PostgreSQL is stopped, unreachable, or rejecting the configured account, pages show **Couldn’t load this page**, and pages and API requests answer `503` with `Retry-After: 5`. The upload page repeats an upload answered this way up to four times by itself. A request whose connection broke while it was running answers `500` instead, because it may have been stored. No page sends visitors to setup. Nobody is signed out: a session that can't be checked keeps its cookie, and an open tab keeps working once the database answers again. The sign-in form says **Couldn’t sign in. Try again.** instead of calling the password wrong, and the attempt isn't recorded as a failed sign-in.

Check the database the same way as for a container that never becomes healthy:

```sh
docker compose ps
docker compose logs --tail=100 db
docker compose exec -T db pg_isready -U flare -d flare
docker compose logs --tail=150 flare
```

Flare draws the error page on the server, without the app's scripts: status `503` while the database can't be reached and `500` for any other failure, the instance's published appearance when Flare can read it within a second and the default appearance otherwise, **Try again** to load the same address, and **Go to your files**. It is sent with `Cache-Control: private, no-cache, no-store, max-age=0, must-revalidate`, so no proxy or CDN keeps it. The same failure on an `/api/` or `/_flare/` address answers the same status with `{ "error": "Internal server error" }` and `Cache-Control: private, no-store` instead.

Flare logs the database error under each failing API route, as `Unhandled server error on GET /path` for the page or request that failed, and as `Could not read settings; page shell uses defaults` when it draws the frame around the error message with the default appearance. Once the database answers again, choose **Try again** or reload the page; nothing in Flare needs repairing. If the setup form appears while the database is reachable, Flare is connected to a database with no accounts: read [Files disappear after redeploying](#files-disappear-after-redeploying) before you complete setup again.

Pages and requests fail the same way while the saved settings document doesn't pass Flare's checks, for example after an edit made directly in the database, and the logged error names the value that failed. Correct that value, or restore it from your [database backup](./maintenance); the next request uses it without a restart.

## Startup logs warn about NEXTAUTH_SECRET

Flare warns at startup when `NEXTAUTH_SECRET` is not set, when it is `your-secret-key-here`, the example value in earlier versions of the repository's `docker-compose.yml` and `.env.example`, and when it is shorter than 32 characters. Without a value nobody can sign in. Anyone can sign session tokens with the published example. A short value also blocks authenticator setup, and invite links, webhooks, and saved SMTP passwords unless `FLARE_EMAIL_ENCRYPTION_KEY` is set.

Generate a value with `openssl rand -hex 32`, set it, and recreate the container. Replacing the published example signs everyone out once and loses nothing else, because Flare never encrypted data with a value that short. Replacing a secret that is already 32 characters or longer is different: follow [secrets and key rotation](/hosting/maintenance#secrets-and-key-rotation) so enrolled authenticators stay readable. [Upgrading from the earlier Compose file](https://flintsh.github.io/Flare/versions/v3.0.1/hosting/docker.html#upgrade-from-the-earlier-repository-compose-file) covers the whole change.

## Logs mention the direct PostgreSQL pool {#direct-postgresql-pool-warnings}

File delivery, share pages, settings, and short-link redirects read PostgreSQL through a direct pool beside Prisma's; see [database connections](./configuration#database-connections). Its warnings don't mean requests failed: whenever the direct pool can't answer, Prisma's pool does. The text after the colon gives the reason, with PostgreSQL's error code in parentheses when there is one.

- **`Direct PostgreSQL pool is off: …`** appears once at startup. `DATABASE_URL` uses an option the direct pool can't apply the way Prisma does, or the first connection failed in a way that waiting won't fix, such as a rejected password or certificate. Every request uses Prisma's pool until the next restart. If you don't need the named option, remove it and restart Flare; otherwise nothing needs to change.
- **`Direct PostgreSQL pool could not connect: …`** means the server refused the connection, had no free connection slots (`53300`), was starting or stopping, or didn't have Flare's tables yet. Flare tries again with the first file or short-link request after 30 seconds. If the line keeps coming back, check that `max_connections` leaves room for both pools in every process.
- **`Direct PostgreSQL pool failed: …`** means a connection the direct pool was using broke, for example because PostgreSQL restarted. Requests use Prisma's pool for 30 seconds, then the direct pool connects again. An occasional line after a database restart needs no action.

`Direct PostgreSQL pool connected` at startup, with its `maxConnections`, shows that the direct pool is working.

## Upload error reference

| Symptom                                                    | Check                                                                                                                                      |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `413` before Flare sees the request                        | Reverse proxy/CDN body-size ceiling; allow multipart overhead                                                                              |
| Maximum upload size message                                | Settings → Storage; the per-file limit applies to admins too                                                                               |
| Quota exceeded                                             | Account usage versus the instance quota; `quotas.bypass` or Administrator exempts total quota                                              |
| `429`                                                      | Wait for the returned retry period; avoid restarting the instance as a rate-limit workaround                                               |
| `401` or `403` from a tool                                 | Token value, scope, expiry, revocation, and required email verification                                                                    |
| Upload session not found after a restart                   | In-progress chunk metadata was local to the previous process/filesystem; start the upload again                                            |
| Upload breaks after a storage change or provenance upgrade | Start a new upload. Part/completion requests reject `409` for a changed actual provider or old session metadata without a recorded target. |
| Small uploads work, large ones fail                        | Proxy timeouts, host request limits, temp disk, memory, and S3 multipart permissions                                                       |

Flare has process-local request throttles as well as persistent email throttles. If unrelated users appear to share a rate limit, inspect your proxy's forwarding headers. A client that connects to the app port directly counts by its own connection's address. The app should receive a trusted client IP, not a spoofed header or the same proxy IP for everyone. Behind a CDN, restore the client address at your proxy or set `FLARE_CLIENT_IP_HEADER`; requests whose headers carry no valid address all share one limit. [Client addresses and rate limits](/hosting/reverse-proxy#client-addresses-and-rate-limits) lists the headers Flare reads and in which order.

## Files disappear after redeploying

If accounts and file records remain but bytes cannot be read, check your storage mount. The official local path is `/app/uploads`, and files written only into the container layer disappear when it is replaced. Restore file bytes from backup into the correct persistent volume.

If accounts and settings also disappeared, inspect the PostgreSQL volume and database URL. You may be connected to a new empty database. Do not complete setup again until you have checked whether the original data still exists.

## Raw links return 500 or 503 {#raw-links-return-500}

`GET /{userUrlId}/{filename}/raw` checks access and storage before counting a view. If the object is already missing, Flare returns `404` without counting and logs **File serve error**. A local file the Flare process cannot read returns `500` and logs `GET /[userUrlId]/[filename]/raw failed` with `EACCES`. Give the user Flare runs as read access to the storage directory. `/api/files/{path}`, the `rawUrl` in upload responses, answers the same `404` and `500` and logs `GET /api/files/[...path] failed`.

Flare waits at most one second for the count. If a local file disappears while Flare counts it, the second storage check can return `404` after the view was counted. A slow or failed count does not stop delivery. Flare logs `Could not save views and downloads yet` on a failed write and retries counts it knows were not saved.

Bun sends local files directly with a 120-second idle timeout. For bodies Flare streams itself, including ranges, Flare closes the stream on failure or disconnect, after 60 seconds of inactivity, or if a reader stays below 1 KiB/s after 60 seconds. `HEAD` probes read object size without opening a stream.

A `503` with `Retry-After: 1` and `Cache-Control: no-store` means the process's [file-delivery admission or stream capacity](/hosting/storage#connection-pools-and-stream-limits) (768 in-flight requests and 192 per client IP before authentication, with IPv6 grouped by `/64`; 256 active streams and 512 queued per process, or 64 active and 128 queued for one account or client IP) is temporarily full under a heavy burst. Wait briefly and retry, scale replicas if sustained traffic exceeds one process, and confirm your reverse proxy forwards real client IPs so unrelated visitors do not share one per-IP budget.

Inspect those log entries, confirm that the original storage object exists and is readable, and check PostgreSQL availability. Restore the missing object from your backup or resolve the storage problem, then retry the raw request and refresh the library. No re-upload or database migration is required for files whose bytes and metadata are intact.

An unknown file URL or a private file requested by an unauthorized visitor returns `404`; a public file with a missing or incorrect password returns `401`. Check [sharing and privacy](/guide/sharing#view-counts) before treating an access denial as a storage failure.

## Downloads show no size or progress

Flare normally sends `Content-Length` with raw files, `/api/files/{path}`, downloads, prepared data exports and archive entries, including ranges and `HEAD` requests. Check these exceptions before changing your proxy settings.

- **Thumbnails.** A resized WebP response has `Content-Length` and no `ETag`. A thumbnail `GET` that streams the original image omits both headers.
- **Large S3 bodies read through Flare.** On S3, a body over 8 MiB that Flare streams from the bucket, at `/raw` or `/api/files/{path}`, has no `Content-Length`, because Bun sends a stream without its length and Flare doesn't hold a large file in memory to measure it. A smaller body streams the same way while the process already holds 64 MiB of bodies in memory, or when the bucket takes more than a second to send it; see [bodies read into memory](./storage#connection-pools-and-stream-limits). Downloads from `/api/files/{id}/download` and prepared exports redirect to a signed S3 URL, and S3 sends the length. On local storage every file has it.
- **Large archive entries.** An entry over 8 MiB is decompressed while it is sent, and so is a smaller one in the same two cases.

Check what a client receives:

```sh
curl -sI https://flare.example.com/USER/FILE/raw
```

If the header is present when you ask Flare directly and missing through your proxy or CDN, that layer is rewriting the response, usually by compressing it; a response compressed on the fly has no fixed length.

Flare itself compresses only its pages, its JSON answers and text files shown in the browser, which keep a `Content-Length`, and never a download. See [compression](./reverse-proxy#compression).

## Image thumbnails fail

Open the failing preview's own address, `/api/files/{id}/thumbnail?w=384`, in the same signed-in browser. A successful response is `200` with image bytes: `image/webp` for a copy Flare resized, or the original under its own type for an SVG, a GIF or another animation, an image over 32 MiB, or one Flare can't decode. `200` with an empty body is still a failure. A library card or **View content** preview whose thumbnail fails shows the file's icon, and so does a [shared folder](/guide/folders#share-a-folder) tile.

Flare resizes previews itself, for private and password-protected images too, and every preview uses the browser's session. If `?w=384` answers a JPEG or PNG with the original instead of `image/webp`, Flare could not resize it: previews still appear but are as large as the files. With `LOG_LEVEL=debug`, the `files` component logs `Thumbnail could not be resized` or `Thumbnail source could not be read` with the reason, such as an image library that has no build for the server's platform. `Thumbnail worker exited` or `Thumbnail worker took too long` means the process that resizes images stopped or did not answer in time. The next request tries again. Flare starts the process for the first resize or when a browser uploads an image. It stops 15 seconds after the last resize finishes or, if no work arrives, 15 seconds after startup.

The first screen of new pictures can take longer while Flare makes previews. It can reuse copies from memory and save still-image copies requested at up to 828 pixels wide and no larger than 256 KiB in the database. After a storage move, open the original file to verify the transfer. A saved preview can still work when the original is missing.

An S3 stream bug in older builds could discard the image before the response started reading it. The direct route then returned an empty `200`, and the optimizer rejected it with `400` and `"url" parameter is valid but internal response is invalid`. Deploy the fixed build, restart all app replicas, and reload open tabs. Existing S3 objects need no re-upload, thumbnail regeneration, bucket permission change, or database migration. If a proxy retained an old empty response, purge the affected thumbnail URL after updating; ordinary file access rules still apply.

If the direct request also fails, check that the session is still valid and has `files.read` for owned images or `content.read` for moderation. Private images are hidden with `404` from other visitors, and password-protected public images require the file password outside authorized owner/moderator sessions. For a `500`, inspect the application logs and storage availability. Keep file passwords and private file URLs out of support reports. See [library preview recovery](/guide/library#understand-activity-and-refresh) and [moderation permissions](/admin/users#moderate-files-and-shortened-links).

## Video thumbnails are missing

A video card that shows a video icon instead of a frame, and a link preview that shows Flare's generic play-button picture, both mean Flare had no frame of that video. Open `/api/files/{id}/thumbnail?w=384` for it in the same signed-in browser. `200` with `image/webp` is a frame; `404` with **No frame to show** means one of these:

- **ffmpeg can't run.** The log has `Video thumbnails are off: ffmpeg could not be run` at `warn`, once per process. The official image includes ffmpeg. For a source install, install it or set [`FLARE_FFMPEG_PATH`](./configuration#core-environment-variables), then restart.
- **The video can't be decoded.** ffmpeg opens MP4, MOV, WebM, Matroska, AVI, Ogg, MPEG-TS and FLV files. It refuses playlists and other formats that name further files or addresses, whatever the upload's type says. With `LOG_LEVEL=debug`, the `files` component logs `Video frame could not be made` with ffmpeg's reason.
- **Making the frame took more than 20 seconds**, as a slow S3 bucket can. A video whose frames are over 40 megapixels, a little more than 8K, gets no frame at all. On S3, ffmpeg reads the video from a signed URL, so the app server must reach the bucket's endpoint itself, not only browsers.

A `503` instead means more than 66 frames were asked for at once, as when a library of new videos first opens; that card shows its icon until the page is reloaded, or, in **View content**, until the dialog is opened again. Flare tries again after ten minutes when ffmpeg couldn't run or took too long, and after a day for a video ffmpeg ran on but got no frame from. Browsers keep the `404` for ten minutes, so reload the library after that. A link preview an app already made keeps its picture: paste the link again.

## Link previews are missing, outdated, or stop playing

A chat app or social network fetches a pasted link from its own servers to draw the [embed](/guide/embeds).

- **No preview anywhere.** The app must reach the instance at the address in the link, over HTTPS, without a login, VPN, or bot challenge in the way. Ask for the link as the app does and read the answer: [check what an app is given](/guide/embeds#check-what-an-app-is-given). A `404` means the file is private or gone.
- **Addresses in the preview use the wrong host or `http`.** They follow `NEXTAUTH_URL` when the request names its host. Set it to the public HTTPS address and make the proxy pass the original `Host`; see [verify the public origin](./reverse-proxy#verify-the-public-origin).
- **The preview is an old one.** Apps keep previews: Discord for about 30 minutes, others longer. Paste the link with an extra query string such as `?v=2`.
- **A video played at first and now doesn't.** A preview made by an earlier build on S3 storage contains a signed URL that expired after six hours. Paste the link again; current previews name the file's `/media` address, which doesn't expire. If new previews also fail, the S3 endpoint isn't reachable from the app's servers: see [signed links](./storage#private-files-and-signed-links).
- **Every link shows a card where the image used to appear on its own.** The instance or the owner chose **Rich embed**; see [the instance's embed](/admin/appearance#embeds).

## S3 failures

| Error or behavior                                              | Likely cause                                                                                                                                                                                             |
| -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Access denied for every upload                                 | Incorrect credentials, bucket, region, or object permissions                                                                                                                                             |
| Signature mismatch                                             | Wrong region/endpoint, changed signed URL, proxy host rewriting, or clock skew                                                                                                                           |
| Browser cannot reach a preview/download URL                    | The configured S3 endpoint is only reachable from the container or private network                                                                                                                       |
| Ordinary uploads work but avatars fail                         | Check the recorded bucket and Flare’s read access. Re-upload legacy pictures that still point to S3; [see compatibility details](/hosting/storage#avatar-compatibility)                                  |
| Files fail immediately after changing provider/bucket          | The bytes were not migrated; changing settings does not move objects                                                                                                                                     |
| Every upload and download fails after an upgrade               | Saved S3 settings are incomplete; [complete them](/hosting/storage#s3-compatible-storage) in Settings                                                                                                    |
| Reads and uploads hang until timeout after heavy media traffic | On older builds, cancelled or `HEAD` streams could exhaust the shared 50-socket S3 pool. Upgrade and restart; current builds isolate read/write pools and close cancelled or idle streams automatically. |
| Expired signed link                                            | Open the original Flare share link again to obtain an authorized fresh URL                                                                                                                               |

Use the endpoint your provider documents for its S3 API, not its web console or a bucket browsing URL. Test path-style access if required by that provider. Do not change a bucket to public as a blanket fix for access errors.

## Accounts, sign-in, and records

| Symptom                                              | First check                                                                                                                                                                                                         |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A deleted account's files are still in storage       | [Pending cleanup jobs](./maintenance#inspect-pending-cleanup). They retry on their own; **Storage provenance is unknown** needs the [original location confirmed](./maintenance#resolve-an-unknown-storage-target). |
| An avatar upload failed or its cleanup stays blocked | [Recover an interrupted avatar write](./maintenance#recover-an-interrupted-avatar-write). The old avatar stays in place until the new one is published.                                                             |
| `503` from `/api/avatars/{filename}`                 | The storage the avatar was saved to can't be resolved. Restore the matching S3 settings.                                                                                                                            |
| SSO sign-in loops or fails                           | Sign in at `/auth/login?local=1` as a local administrator, then search the server log for `SSO sign-in failed:`. See [single sign-on](/admin/sso).                                                                  |
| SSO says an account already exists                   | Accounts are never linked by email address. See [account creation and identity](/admin/sso#account-creation-and-identity).                                                                                          |
| Account email doesn't arrive                         | Delivery status in **Settings → Email**. Password recovery needs a verified address on a local account. See [account email](/admin/email).                                                                          |
| Passkeys or authenticator codes are refused          | The hostname must be the one in `NEXTAUTH_URL`, and the device's clock must be right. See [recovery](/guide/security#recover-when-required-passkeys-are-unavailable).                                               |
| Authenticators stopped working after a deployment    | Restore the previous `NEXTAUTH_SECRET`; authenticator secrets are encrypted with it. See [sign-in security](/admin/users#account-sign-in-security).                                                                 |
| Audit events are missing                             | Clear the filters and widen the time range, then check [retention](/admin/audit#retention-and-operational-limits) and that you have `audit.read`.                                                                   |

## Webhook deliveries fail

Inspect delivery history under Profile → Integrations. Confirm the receiver returns a successful HTTP status promptly, accepts the actual payload, and validates the signature using the original raw body. Check its public HTTPS reachability and DNS results from the server's network.

Private IPs and HTTP are denied unless the operator explicitly enables `FLARE_WEBHOOK_ALLOW_PRIVATE_NETWORK=true`. Redirecting a webhook URL is not a substitute for setting its final destination. If all existing webhooks fail after a secret change, check the encryption key before changing receiver signatures. [API and webhook documentation](/api/).

## Visual search finds nothing

Check the **Search** card in **Settings → General**:

- **The model could not be downloaded.** Open **Existing files** for the error. The log has `Visual search model is unavailable` at `warn` from the `visual-search` component. Flare needs to reach `huggingface.co` over HTTPS once; it tries again within 15 minutes. Without internet access, put the model's files in a directory and set [`FLARE_VISUAL_SEARCH_MODEL_DIR`](./configuration#core-environment-variables). A download that doesn't match its checksum is deleted and never used.
- **Older files aren't counted as indexed.** Open **Existing files** and choose **Index existing files** to include files uploaded before visual search was on. Watch the count rise; new uploads are indexed within about 15 seconds.
- **Files are listed as could not be indexed.** Each one has its reason. Visual search takes stills from videos with ffmpeg, as [video thumbnails](#video-thumbnails-are-missing) do, so without ffmpeg videos fail with `No frames could be taken from the video`. Storage errors show as `The file could not be read from storage` and are tried 5 times over about 2.5 hours. Fix the cause, then choose **Index existing files**: every failed file is tried again. See [Index existing files](../admin/#index-existing-files).
- **Searches still miss what a picture shows.** Queries under three characters and ones that look like file names or codes, such as `IMG_4102`, skip visual matching. The library still checks filenames and extracted image text. Describe what the picture shows in English words, including at least one word of three letters or more.
- **The files are indexed, but a description finds nothing.** Only clear matches are shown. Describe what the picture plainly shows, such as `red car` rather than `vehicle`.
- **A search waits a second or two.** That is the model starting after 5 idle minutes. If it takes more than 8 seconds, the search answers with name and text matches only and the model keeps starting for the next one.

## Visual search shows unrelated files

Visual search shows only files that clearly look like the words, but it matches by resemblance, so a file that looks much like them can still come up. Files that match by name or by the text in them are always shown, so check whether the words appear in the file's name or in its image text.

The model process logs nothing on success. If it exits, the next search or indexing run starts it again. An indexing failure logs `Search indexing failed for a file` with the file ID, which try it was, and the underlying error.

## Searches are slow in a large library

Add the [text search index](./maintenance#text-search-index). An upgrade builds it by itself only in a small library.

## OCR, expiration, or delivery jobs seem delayed

Flare's application process must remain running for background work. Check startup logs, database reachability, memory pressure, and whether the host sleeps the service. OCR is enabled in Settings → General and may be opted out for an upload. Processing an image takes time and does not guarantee useful extracted text.

OCR needs its model before it reads anything. If **Settings → General → Search** shows **Download failed**, open **Existing files** for details. If it says **The OCR model could not be downloaded**, the server can't reach Hugging Face: allow `huggingface.co` and its file host, or give Flare the files with [`FLARE_OCR_MODEL_DIR`](./configuration#core-environment-variables). Flare tries the download again within 15 minutes, and logs it from the `ocr` component. Until then, **Extract text** answers **Flare is getting ready to read images. Try again in a minute.**, and the request doesn't count toward the reading limit. With **Read text in images** on, uploaded images and the image someone asked about wait in the indexing queue and are read once the model is there, with no need to ask again. With it off, choose **Extract text** again once the model is there.

With `audit.read`, filter [Audit log](/admin/audit) for the relevant file and processing outcomes, then compare the timestamps with worker diagnostics. Recorded OCR events retain outcomes rather than extracted text.

Flare checks expiration when someone opens a file, even if the worker has yet to apply the scheduled action. Email, webhooks, storage cleanup and background indexing keep their queues in the database. A green `/api/health` response cannot tell you whether those jobs succeeded.

Each Flare process reads one image at a time. Uploads and **Extract text** share that queue. A request waits up to 60 seconds and then answers `202` while reading continues. Up to ten new manual readings can wait in the queue. At most 30 requests can wait for results at once, including requests for an image already being read. Further requests get `503`. Each account, or client address for anonymous visitors, can start 20 readings per 10 minutes before getting `429`. Correct client addresses depend on your [proxy configuration](/hosting/reverse-proxy).

The manual queue and its five-minute cooldown after a failed reading live in memory. After a restart, try **Extract text** again. With **Read text in images** on, Flare also saves work waiting for the model or a retry after a temporary failure in the [indexing queue](/admin/#index-existing-files). Pausing indexing removes waiting requests. A failed retry keeps any earlier text.

## Archive operations fail or stay busy

Wait as long as `Retry-After` says after a `429`, and at least 30 seconds after a listing failed. See the [limits and formats](/guide/archives#supported-sizes-and-formats) and what each [status code](/api/archives#errors) means. If previews fail behind a proxy, confirm that it passes `Range` headers and `206` responses through. If previews of a protected archive answer `401` after a restart, check that every process has the same `NEXTAUTH_SECRET`.

## Collect a useful support report

Include the installed release/channel and commit when shown, deployment method, storage backend, a brief reproduction, HTTP status, and relevant sanitized logs with timestamps. An error no request caught is logged as `Uncaught exception` or `Unhandled promise rejection`; Flare keeps serving, but include the entry, since it is a bug. State whether the problem began after an upgrade or configuration change.

Remove passwords, database URLs containing credentials, API/upload tokens, webhook secrets, private file links, and recovery links before posting. Report reproducible issues through the [Flare issue tracker](https://github.com/FlintSH/Flare/issues) or ask the community in [Discord](https://discord.gg/mwVAjKwPus).
