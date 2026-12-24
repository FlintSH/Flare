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

The image's health check requests `/api/health` inside the container. Failed checks in the first 150 seconds don't count, which leaves time for the database wait, up to two minutes, and migrations: `docker compose ps` shows `health: starting` until a check succeeds, then `healthy`. After those 150 seconds, three failed checks 10 seconds apart mark the container `unhealthy`. Earlier images allowed 10 seconds, so a start that waited for the database or applied migrations could show `unhealthy` until Flare answered.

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

While Flare can't read its database, for example because PostgreSQL is stopped, unreachable, or rejecting the configured account, pages show **Couldn’t load this page**, API requests that read the instance settings answer `500`, and `GET /api/setup/check` answers `503`. No page sends visitors to setup. Nobody is signed out: a session that can't be checked keeps its cookie, and an open tab keeps working once the database answers again. The sign-in form says **Couldn’t sign in. Try again.** instead of calling the password wrong, and the attempt isn't recorded as a failed sign-in. Earlier versions treated an unreadable database as a new instance and showed the first-run setup form instead, and a request that couldn't read the settings used the defaults: open registration, local storage, and the stock appearance.

Check the database the same way as for a container that never becomes healthy:

```sh
docker compose ps
docker compose logs --tail=100 db
docker compose exec -T db pg_isready -U flare -d flare
docker compose logs --tail=150 flare
```

Flare draws the error page on the server, without the app's scripts: status `500`, the instance's published appearance when Flare can read it within a second and the default appearance otherwise, **Try again** to load the same address, and **Go to your files**. It is sent with `Cache-Control: private, no-cache, no-store, max-age=0, must-revalidate`, so no proxy or CDN keeps it. An unexpected failure on an `/api/` or `/_flare/` address answers `500` with `{ "error": "Internal server error" }` and `Cache-Control: private, no-store` instead.

Flare logs the database error under `GET /api/setup/check failed` when a browser checks setup, under each failing API route, as `Unhandled server error on GET /path` for the page or request that failed, and as `Could not read settings; page shell uses defaults` when it draws the frame around the error message with the default appearance. Once the database answers again, choose **Try again** or reload the page; nothing in Flare needs repairing. In earlier versions, **Try again** showed the error again until the page was reloaded. If the setup form appears while the database is reachable, Flare is connected to a database with no accounts: read [Files disappear after redeploying](#files-disappear-after-redeploying) before you complete setup again.

Pages and requests fail the same way while the saved settings document doesn't pass Flare's checks, for example after an edit made directly in the database, and the logged error names the value that failed. Correct that value, or restore it from your [database backup](./maintenance); the next request uses it without a restart. Earlier versions quietly used the default settings until the document was corrected.

## Startup logs warn about NEXTAUTH_SECRET

Flare warns at startup when `NEXTAUTH_SECRET` is not set, when it is `your-secret-key-here`, the example value in earlier versions of the repository's `docker-compose.yml` and `.env.example`, and when it is shorter than 32 characters. Without a value nobody can sign in. Anyone can sign session tokens with the published example. A short value also blocks authenticator setup, and invite links, webhooks, and saved SMTP passwords unless `FLARE_EMAIL_ENCRYPTION_KEY` is set.

Generate a value with `openssl rand -hex 32`, set it, and recreate the container. Replacing the published example signs everyone out once and loses nothing else, because Flare never encrypted data with a value that short. Replacing a secret that is already 32 characters or longer is different: follow [secrets and key rotation](/hosting/maintenance#secrets-and-key-rotation) so enrolled authenticators stay readable. [Upgrading from the earlier Compose file](/hosting/docker#upgrade-from-the-earlier-repository-compose-file) covers the whole change.

## Logs mention the direct PostgreSQL pool {#direct-postgresql-pool-warnings}

File delivery and short-link redirects read PostgreSQL through a direct pool beside Prisma's; see [database connections](./configuration#database-connections). Its warnings don't mean requests failed: whenever the direct pool can't answer, Prisma's pool does. The text after the colon gives the reason, with PostgreSQL's error code in parentheses when there is one.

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

`GET /{userUrlId}/{filename}/raw` checks access, opens the stored content, and saves one view before serving the response. A stored object that is gone, including a local file removed between the size check and opening it, returns `404` without counting a view and logs **File serve error**. A local file the Flare process isn't allowed to read returns `500` without counting a view and logs `GET /[userUrlId]/[filename]/raw failed` with `EACCES`: give the user Flare runs as read access to the storage directory. A failed or timed-out database counter write (bounded to 30 seconds) returns `500` without serving the content and logs `GET /[userUrlId]/[filename]/raw failed`. Both full and range responses close acquired streams on these failures, on client disconnect, after 60 seconds of stream inactivity, or if a slow reader stays below 1 KiB/s after 60 seconds, so repeated or cancelled requests do not retain file descriptors or S3 sockets. `HEAD` probes read object size only and do not open a stream.

A `503` with `Retry-After: 1` and `Cache-Control: no-store` means the process's [file-delivery admission or stream capacity](/hosting/storage#connection-pools-and-stream-limits) (768 in-flight requests and 192 per client IP before authentication, with IPv6 grouped by `/64`; 256 active streams and 512 queued per process, or 64 active and 128 queued for one account or client IP) is temporarily full under a heavy burst. Wait briefly and retry, scale replicas if sustained traffic exceeds one process, and confirm your reverse proxy forwards real client IPs so unrelated visitors do not share one per-IP budget.

Inspect those log entries, confirm that the original storage object exists and is readable, and check PostgreSQL availability and write permissions. Restore the missing object from your backup or resolve the storage/database problem, then retry the raw request and refresh the library. A counter write rejected by PostgreSQL adds no view; if a counter write times out after 30 seconds, the response still answers `500` without serving content and releases its slot, though an already-dispatched database update can still commit once PostgreSQL responds. No re-upload or database migration is required for files whose bytes and metadata are intact.

An unknown file URL or a private file requested by an unauthorized visitor returns `404`; a public file with a missing or incorrect password returns `401`. Check [sharing and privacy](/guide/sharing#view-counts) before treating an access denial as a storage failure.

## Downloads show no size or progress

Flare sends `Content-Length` with raw files, `/api/files/{path}`, downloads, thumbnails, prepared data exports, and archive entries, for whole files, ranges, and `HEAD` requests. Two kinds of answer arrive in chunks without it:

- **Large S3 bodies read through Flare.** On S3, a body over 8 MiB that Flare streams from the bucket, at `/raw` or `/api/files/{path}`, has no `Content-Length`, because Bun sends a stream without its length and Flare doesn't hold a large file in memory to measure it. A smaller body streams the same way while the process already holds 64 MiB of bodies in memory, or when the bucket takes more than a second to send it; see [bodies read into memory](./storage#connection-pools-and-stream-limits). Downloads from `/api/files/{id}/download` and prepared exports redirect to a signed S3 URL, and S3 sends the length. On local storage every file has it.
- **Large archive entries.** An entry over 8 MiB is decompressed while it is sent, and so is a smaller one in the same two cases.

Check what a client receives:

```sh
curl -sI https://flare.example.com/USER/FILE/raw
```

If the header is present when you ask Flare directly and missing through your proxy or CDN, that layer is rewriting the response, usually by compressing it; a response compressed on the fly has no fixed length. Builds of `main` after 3.2.0 that ran on Bun, before this was fixed, sent every file in chunks without a length.

Flare itself compresses only its pages and JSON answers, which keep their `Content-Length`, and never file content. See [compression](./reverse-proxy#compression).

## A file still shows 404 after it was made public {#file-still-404-after-made-public}

When a CDN sits in front of Flare, a visitor, or you while signed in, may keep seeing **not found** at a file's share address after the file is made public. Builds of `main` after 3.2.0 that ran on Bun, before this was fixed, sent share pages, password prompts, shared folder pages, and not-found pages without `Cache-Control`. A CDN that caches by file extension, as Cloudflare does by default for addresses ending in `.png`, `.jpg`, `.mp4`, `.pdf`, and similar, then stored a private file's `404` under its share address and kept answering it. Cloudflare also adds `Cache-Control: max-age=14400` to an answer that has none, so browsers kept the `404` for up to four hours too.

Flare now sends `Cache-Control: private, no-cache, no-store, max-age=0, must-revalidate` with every page on file and folder addresses, including their `404` and redirect answers, and a CDN that follows origin headers keeps none of them. After upgrading:

1. Purge the affected addresses in the CDN, or purge everything.
2. Reload the page without the browser cache: <kbd>Shift</kbd> and the reload button, or clear the site's cached data.

Check that the header arrives through the CDN, here with a file name that doesn't exist:

```sh
curl -sI https://flare.example.com/USER/no-such-file.png | grep -iE '^(HTTP|cache-control|cf-cache-status)'
```

Expect `404`, the `private, no-cache, no-store, …` value, and on Cloudflare `cf-cache-status: BYPASS` or `DYNAMIC`. A `HIT` means a CDN rule caches regardless of origin headers, such as Cloudflare's **Cache Everything** with an edge TTL: exclude share addresses from it. File bytes weren't affected: `/api/files/{path}` already sent `no-cache` (a year for public video, by design), and a `/raw` address doesn't end in an extension.

## Image thumbnails fail

Open the failing preview's own address, `/api/files/{id}/thumbnail?w=384`, in the same signed-in browser. A successful response is `200` with image bytes: `image/webp` for a copy Flare resized, or the original under its own type for an SVG, a GIF or another animation, an image over 32 MiB, or one Flare can't decode. `200` with an empty body is still a failure. A library card or **View content** preview whose thumbnail fails shows the file's icon, and so does a [shared folder](/guide/folders#share-a-folder) tile.

Flare resizes previews itself, for private and password-protected images too, and every preview uses the browser's session. Earlier builds sent public previews through `/_next/image`, which fetched the thumbnail without a session, and sent every other preview as the whole original. A proxy or CDN rule written for `/_next/image` no longer affects previews. If `?w=384` answers a JPEG or PNG with the original instead of `image/webp`, Flare could not resize it: previews still appear but are as large as the files. With `LOG_LEVEL=debug`, the `files` component logs `Thumbnail could not be resized` or `Thumbnail source could not be read` with the reason, such as an image library that has no build for the server's platform. `Thumbnail worker stopped before answering` means the separate process that resizes images exited or stopped answering while it held that image. That isn't about the image: the next request for it tries again, and a new process starts on its own.

Copies are kept in each app process's memory and made again after a restart, so the first screen of previews after a restart takes longer than later ones.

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

## A deleted account still has objects in storage

Whole-account deletion removes account records immediately and queues file/avatar cleanup for the background worker. Storage downtime, a changed S3 target, or unknown historical storage locations can leave those jobs pending. Inspect the [cleanup queue and retry times](/hosting/maintenance#inspect-pending-cleanup), then correct the reported connectivity, permissions, or target mismatch. Temporary failures retry automatically across restarts. **Storage provenance is unknown** blocks retries until an operator [verifies the original location and resets the job to pending](/hosting/maintenance#resolve-an-unknown-storage-target). The current backend and the migration's `previousTarget` diagnostic hint are not proof of that location.

Keep the original local uploads volume mounted for local jobs. S3 jobs need the saved bucket, region, endpoint, and path-style identity to match their recorded target, plus working current credentials. They never redirect cleanup to a new bucket. An already-issued signed URL can remain usable until its object is removed or the URL expires.

If no job exists, confirm whether the deletion happened before the durable-cleanup migration or was an individual file deletion; those older or separate operations are not backfilled into the account queue. Check sanitized logs and backups before reconciling orphaned objects. Account deletion does not remove backups, object versions, or external caches.

## An avatar upload failed or cleanup remains blocked

A new avatar is published only after the storage write succeeds and the account's current permission and quota pass a second check. A deleted account or revoked `profile.update` permission can reject an upload that was already in progress. The old avatar stays in place if publication fails. An image over 2 MB, of a type other than PNG, JPEG, GIF, or WebP, or whose content isn't one of those is refused before anything is written, so it leaves no cleanup row.

Inspect the [cleanup queue](/hosting/maintenance#inspect-pending-cleanup). A `writePending = true` row protects an active or interrupted avatar write from premature deletion. A restart deliberately does not clear that flag. If a writer crashed, follow [interrupted-write recovery](/hosting/maintenance#recover-an-interrupted-avatar-write): stop every possible old writer before releasing the one verified record.

A fresh request to `/api/avatars/{filename}` returns `404` for a key no longer referenced by an account. For a newly recorded avatar, `503` means its stored target cannot be resolved; restore matching S3 settings if applicable. Do not point it at another bucket merely because an identically named key exists there.

## OIDC sign-in loops or rejects an account

Use `/auth/login?local=1` to reach password sign-in as a local administrator. Check the configured issuer's discovery URL and the provider redirect URI, which must be `https://your-host/api/auth/callback/oidc`.

For a generic SSO failure, search the server log for `SSO sign-in failed:`. The rest of the line is the reason, such as a token endpoint answer (`OIDC token exchange failed with status 400: invalid_client`) or an ID token check. [What Flare checks](/admin/sso#what-flare-checks) lists them.

An **account already exists** error does not mean a user can link it by matching an email address. Local accounts remain local; existing OIDC accounts remain tied to the original issuer and subject. With auto-provisioning disabled, a manually created account with the same email is not a linked identity. [OIDC behavior and error guide](/admin/sso).

## Account email is not arriving

Open Settings → Email and inspect delivery status and sanitized errors. A message accepted by SMTP may still be in spam or rejected later by the provider. Check provider logs, sender authorization, credentials, TLS mode, and DNS mail authentication.

Missing recovery mail can also be expected: recovery requires a verified address on a local password account. The public form does not disclose whether an address is eligible. An old account's saved address is not automatically proof of mailbox ownership.

If a managed field cannot be edited, its environment override is active. If decryption errors started after redeployment, restore the original encryption key. For policy lockout, see [email recovery](/admin/email#recover-from-an-email-lockout).

## Webhook deliveries fail

Inspect delivery history under Profile → Integrations. Confirm the receiver returns a successful HTTP status promptly, accepts the actual payload, and validates the signature using the original raw body. Check its public HTTPS reachability and DNS results from the server's network.

Private IPs and HTTP are denied unless the operator explicitly enables `FLARE_WEBHOOK_ALLOW_PRIVATE_NETWORK=true`. Redirecting a webhook URL is not a substitute for setting its final destination. If all existing webhooks fail after a secret change, check the encryption key before changing receiver signatures. [API and webhook documentation](/api/).

## Visual search finds nothing

Check the **Search** card in **Settings → General**:

- **The model could not be downloaded.** Open **Existing files** for the error. The log has `Visual search model is unavailable` at `warn` from the `visual-search` component. Flare needs to reach `huggingface.co` over HTTPS once; it tries again within 15 minutes. Without internet access, put the model's files in a directory and set [`FLARE_VISUAL_SEARCH_MODEL_DIR`](./configuration#core-environment-variables). A download that doesn't match its checksum is deleted and never used.
- **Older files aren't counted as indexed.** Open **Existing files** and choose **Index existing files** to include files uploaded before visual search was on. Watch the count rise; new uploads are indexed within about 15 seconds.
- **Files are listed as could not be indexed.** Each one has its reason. Visual search takes stills from videos with ffmpeg, as [video thumbnails](#video-thumbnails-are-missing) do, so without ffmpeg videos fail with `No frames could be taken from the video`. Storage errors show as `The file could not be read from storage` and are tried 5 times over about 2.5 hours. Fix the cause, then choose **Index existing files**: every failed file is tried again. See [Index existing files](../admin/#index-existing-files).
- **Searches still match only names.** Short queries (under three characters) and ones that look like file names or codes, such as `IMG_4102`, are not matched visually. Describe what the picture shows in English words.
- **The files are indexed, but a description finds nothing.** Only clear matches are shown. Describe what the picture plainly shows, such as `red car` rather than `vehicle`.
- **A search waits a second or two.** That is the model starting after 5 idle minutes. If it takes more than 8 seconds, the search answers with name and text matches only and the model keeps starting for the next one.

## Visual search shows unrelated files

Visual search shows only files that clearly look like the words, but it matches by resemblance, so a file that looks much like them can still come up. Files that match by name or by the text in them are always shown, so check whether the words appear in the file's name or in its image text.

The model process logs nothing on success. If it exits, the next search or indexing run starts it again. An indexing failure logs `Search indexing failed for a file` with the file ID, which try it was, and the underlying error.

## OCR, expiration, or delivery jobs seem delayed

Flare's application process must remain running for background work. Check startup logs, database reachability, memory pressure, and whether the host sleeps the service. OCR is enabled in Settings → General and may be opted out for an upload. Processing an image takes time and does not guarantee useful extracted text.

OCR needs its model before it reads anything. If **Settings → General → Search** shows **Download failed**, open **Existing files** for details. If it says **The OCR model could not be downloaded**, the server can't reach Hugging Face: allow `huggingface.co` and its file host, or give Flare the files with [`FLARE_OCR_MODEL_DIR`](./configuration#core-environment-variables). Flare tries the download again within 15 minutes, and logs it from the `ocr` component. Until then, **Extract text** answers **Flare is getting ready to read images. Try again in a minute.**, and the request doesn't count toward the reading limit. With **Read text in images** on, uploaded images and the image someone asked about wait in the indexing queue and are read once the model is there, with no need to ask again. With it off, choose **Extract text** again once the model is there.

With `audit.read`, filter [Audit log](/admin/audit) for the relevant file and processing outcomes, then compare the timestamps with worker diagnostics. Recorded OCR events retain outcomes rather than extracted text.

Expiration is a background action; an unavailable process cannot apply it on schedule. Email, webhook, and account storage-cleanup jobs use durable queues and retries, while image OCR work has process-local queue state. A green `/api/health` response does not certify that any of these jobs succeeded.

Each Flare process reads one image at a time. Automatic OCR after upload and **Extract text** requests share that queue, so a burst of uploads delays manual requests and the reverse. A request waits up to 60 seconds and then answers `202` while reading continues. At most ten new images wait to be read, and at most 30 requests wait for results at once, including requests for an image that is already being read; more get `503`. Each account, or client address for anonymous visitors, can start 20 readings per 10 minutes before getting `429`. After a failed reading, Flare waits 5 minutes before trying that image again. All of this state is in memory: a restart clears it, and queued work that hadn't finished is not resumed. Ask for **Extract text** again after a restart. Correct client addresses depend on your [proxy configuration](/hosting/reverse-proxy).

## Audit activity is missing

Open [Audit log](/admin/audit), clear the filters, and widen the time range. History starts with the session/audit migration; earlier activity is not backfilled. If `FLARE_AUDIT_RETENTION_DAYS` is set, events older than that many days have been deleted; filter **Category** to `system` and look for `audit.retention.applied` events to see when and how many. During a heavy `503` capacity-shedding burst, marked overload responses past the 500-event overload queue cap fold into a single `system.overload_audit_summarized` event (`details.omitted`) in category `system` instead of blocking responses or crowding out healthy reads. Confirm the caller has `audit.read`, then check PostgreSQL availability, migration status, disk space, and application diagnostics for audit-write failures. Create one disposable file and refresh the log to test current ingestion. Most audit writes are best effort, so a missing event is not proof that an operation failed or never happened. Account deletion’s per-file evidence is transactional and rolls back deletion if the insert fails.

A direct S3 request, a cache hit, a provider-side sign-in rejection, or an external database change may need the corresponding infrastructure logs. Avoid sharing private filenames, actor details, and request metadata in a public report without reviewing them.

## Archive operations fail or stay busy

First distinguish the ordinary upload from archive processing. A successfully uploaded RAR, 7z, cut-off, or damaged archive stays downloadable even when the archive browser can't read it. Browsing lists every entry it can read and marks encrypted, unsupported, linked, or unsafe entries individually; extraction still rejects archives containing them, and archives over the extraction limits. Check the [supported formats and limits](/guide/archives#supported-sizes-and-formats). A listing that stops early names its reason: the 100,000-entry limit, the two-minute listing budget (or 64 GiB of uncompressed TAR.GZ or GZIP data), or damage after the listed entries.

Check which entrypoint is in use. Owner-library browsing and extraction require the owner's browser session; a moderator permission does not replace source ownership there. Share-page browsing and entry downloads follow the file's normal visibility/password rules, including privileged owner or `content.read` access. Missing/changed passwords can return `401`; private or removed files return `404` to ineligible viewers. Named tokens do not grant access to either route set. Extraction remains in the owner's library and additionally needs upload/folder permissions, a valid owned destination, enough account quota, and output files within the instance's size limit.

For `429`, honor `Retry-After`: five seconds for capacity, or 60 seconds for the per-IP shared limits. Each application process reads two archive listings at once with 32 more waiting, lets one account or IP address start at most four unfinished listings, streams up to 64 entry responses (8 per account or IP address), runs two extraction or creation operations (one per account), and allows 32 pending shared request bodies. Shared pages also allow 120 listing and 600 entry requests per IP per minute. Incomplete, malformed, or unauthorized shared submissions never start reading an archive.

A listing that failed returns the same error for 30 seconds without reading the archive again; wait that long before retrying after fixing storage. If a TAR.GZ or GZIP listing is slow, that is the one-time decompression pass. It reads the whole object (from S3 too) and uses CPU in proportion to the uncompressed size; later openings are immediate while the listing stays in the [128 MiB per-process cache](./storage#archive-processing). Large TARs on S3 make one range request per member header. If seeking in a video or loading text previews fails behind a proxy, confirm that it passes `Range` headers and `206` responses through.

For `408`, distinguish a shared body that took more than five seconds, a browser that cancelled a request (closing a preview or seeking can do this routinely), and extraction or creation that exceeded 120 seconds. Retry a stalled submission on a stable connection and inspect proxy body timeouts. For slow extraction, inspect application/storage logs, temporary disk capacity, S3 connectivity, and proxy timeouts. Reduce the archive or selection instead of repeatedly submitting the same oversized job. The originals remain unchanged and a failed operation does not publish a partial output set. See [archive resource requirements](./storage#archive-processing).

A `504` on archive requests means preparing an entry response took more than 60 seconds, or storage sent no data for 60 seconds while a listing was read. Check S3 or disk health and connectivity; the request releases its capacity rather than waiting indefinitely.

A `413` with "This file is too far into a compressed archive for Flare to read" means that opening the entry would require decompressing more than 1 GiB before its first byte. Common compressors leave resume points much closer together, so this takes an unusual or crafted file. Download the whole archive to open that entry. Seeking more than 1 GiB into a compressed (deflated) ZIP entry sends the entry from its start instead, so a media player may not be able to jump that far; archives that store media uncompressed seek anywhere.

If previews of a protected shared archive start returning `401` across replicas or after a restart, check that every process has the same stable `NEXTAUTH_SECRET`; archive unlock cookies are signed with a key derived from it.

## Collect a useful support report

Include the installed release/channel and commit when shown, deployment method, storage backend, a brief reproduction, HTTP status, and relevant sanitized logs with timestamps. An error no request caught is logged as `Uncaught exception` or `Unhandled promise rejection`; Flare keeps serving, but include the entry, since it is a bug. State whether the problem began after an upgrade or configuration change.

Remove passwords, database URLs containing credentials, API/upload tokens, webhook secrets, private file links, and recovery links before posting. Report reproducible issues through the [Flare issue tracker](https://github.com/FlintSH/Flare/issues) or ask the community in [Discord](https://discord.gg/mwVAjKwPus).

## Authenticator and passkey sign-in

For rejected authenticator codes, check the device's automatic time, the account/instance entry in the authenticator, and whether the code was already used. Rate limits and expired setup/challenge state require waiting or starting the action again. Use an unused recovery code or registered passkey if available. Password recovery and `FLARE_EMAIL_ENABLED=false` do not disable two-factor authentication.

For passkeys, confirm the browser is using the canonical HTTPS origin in `NEXTAUTH_URL`, and that the passkey was registered on its hostname. The proxy must preserve the public origin. A renamed hostname needs newly registered passkeys; a production credential cannot be exercised on an unrelated local restore URL. Cancelling a device prompt is recoverable by retrying or choosing another method.

If an account explicitly requires passkeys, correct passwords, authenticator codes, and SSO are intentionally rejected. Use a registered passkey or **Use a passkey recovery code** with the account's current email and an unused dedicated code. These codes are separate from password-plus-authenticator recovery codes and need no password. Successful emergency recovery keeps the requirement on and gives five minutes to add a key, replace the dedicated codes, or choose **Allow other sign-in methods**. Password reset, an administrator email/password edit, and `FLARE_EMAIL_ENABLED=false` do not remove the requirement. A last-key removal is refused while it remains enabled.

Dedicated recovery matches email addresses case-insensitively. If an unused dedicated code is rejected, check for legacy accounts whose addresses differ only by capitalization. An ambiguous address is rejected without spending the code; the public error does not disclose that collision. Follow the [administrator address-collision guidance](/admin/users#account-sign-in-security) to establish distinct addresses for the separate accounts. A working registered passkey remains an option while the collision is investigated.

If a deployment made existing authenticators unreadable, restore the matching `NEXTAUTH_SECRET` rather than changing factor records ad hoc. A dedicated `FLARE_EMAIL_ENCRYPTION_KEY` does not recover authenticators encrypted under another session secret. Recovery hashes do not require that encryption key: use password plus an authenticator recovery code when the passkey requirement is off, or a dedicated passkey recovery code when it is on. A registered passkey also remains an option. Either eligible recovery sign-in supplies five minutes of fresh proof, so even the last matching code can begin repair without spending a second code. Re-enroll the authenticator under the intended stable key. If all permitted methods and matching recovery codes are lost, there is no dashboard bypass: investigate with the operator under your instance's account-recovery process. See the [user recovery guide](/guide/security#recover-when-required-passkeys-are-unavailable) and [operator migration guidance](./maintenance#two-factor-authentication-and-passkey-migration).
