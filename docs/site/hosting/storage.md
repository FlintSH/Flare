---
description: Choose local or S3-compatible storage, configure limits and quotas, and understand provider changes and signed links.
---

# Storage, limits, and quotas

Choose a storage backend during setup or under **Settings → Storage**. Changing this section requires `settings.storage`; navigating Settings also uses `settings.read`. This controls where file bytes live. PostgreSQL remains required for both backends.

<Screenshot src="/screenshots/preferences/settings-storage.png" alt="Flare Storage settings showing the storage provider and upload limits" caption="Storage and quota controls live together in Settings." />

Session records, login history, and [audit events](/admin/audit) are stored in PostgreSQL, independently of local/S3 file bytes. They do not count toward a user's uploaded-file quota. Monitor database growth and preserve these records in [backups](./maintenance#sessions-and-audit-log-migration); deleting an uploaded object does not remove its historical audit metadata.

## Local storage

Local storage writes beneath the application's `uploads` directory: **`/app/uploads` in the official container**. Mount a persistent volume there. The app runs as UID/GID `1001`; its entrypoint prepares upload-directory ownership on startup.

Use local storage when one server has enough disk and you want the fewest moving parts. File previews and downloads stream through the Flare app, so server disk speed and network bandwidth influence transfers. The app supports range reads for media seeking.

The temporary directory is separate: `/app/tmp` contains in-progress upload state and local multipart parts. On local storage, part uploads stream directly to temporary files on disk without buffering the whole part in RAM (up to **1 GiB** per part), and finishing a chunked upload renames a single-part upload in place or joins multi-part uploads through a temporary file before atomically renaming the finished file and deleting its parts. Leave `/app/tmp` writable with enough free space. Stopping the app during a large upload can require the user to restart that upload. A large upload someone cancels on **Upload** has its parts deleted at once, and one left unfinished for **24 hours** of inactivity is cleaned up by the app's hourly sweep; earlier builds expired sessions after one hour and left local parts behind until someone deleted them. Personal [data exports](/guide/account#export-your-data) don't use it: they read each file from storage straight into the ZIP, one at a time, and write the ZIP to storage as described under [Data exports](#data-exports).

## S3-compatible storage

Create a bucket and credentials with your provider, then enter:

| Setting               | What to enter                                                                                     |
| --------------------- | ------------------------------------------------------------------------------------------------- |
| **S3 bucket**         | The existing bucket name, without a URL or object path                                            |
| **Region**            | The region identifier expected by your provider                                                   |
| **Access key ID**     | A credential dedicated to this Flare instance                                                     |
| **Secret access key** | Its corresponding secret                                                                          |
| **Custom endpoint**   | Your provider's HTTP(S) S3 API origin; leave empty for the AWS regional default                   |
| **Force path style**  | Enable when your compatible provider expects `endpoint/bucket/key` rather than a bucket subdomain |

The provider is configured through saved instance settings. Flare does not read `S3_BUCKET`, `AWS_ACCESS_KEY_ID`, or an IAM role as substitutes for these configured credentials.

Setup and **Settings → Storage** check S3 settings the same way: the bucket, region, access key ID, and secret access key are required, and a custom endpoint must be an HTTP or HTTPS URL. Settings adds `https://` to an endpoint typed without a scheme, as before. It checks the values as they will be saved, so a key field left blank keeps the saved key. A save that fails the check answers `400` with the missing or invalid value, for example **Bucket name is required**, and saves nothing. Earlier versions saved incomplete S3 settings from Settings, and Flare then wrote new files to local disk instead. Neither check connects to the bucket.

Flare stores files only where the saved settings say. If the saved S3 settings can't be used, for example ones an earlier version saved incomplete, uploads, downloads, and previews fail instead of using local storage, and each app process logs `Storage is unavailable until its settings are fixed` with the missing value once, until the settings change. Complete or correct them under **Settings → Storage**. Earlier versions quietly fell back to local storage. Files they wrote that way are on the app's local `uploads` volume; copy them to the bucket as described under [changing backend or bucket](#changing-backend-or-bucket).

The credential needs the object operations Flare uses: read, write, delete, object metadata, and multipart upload/list-parts/complete/abort. Flare aborts a multipart upload when someone cancels it, and the hourly sweep aborts ones left unfinished for **24 hours** of inactivity, so their parts stop costing storage. Earlier builds never aborted them; a bucket lifecycle rule that aborts incomplete multipart uploads after a day or two is still a sensible safety net, for uploads from those builds and for an app stopped mid-upload. Bucket listing and copying are used by storage-level folder operations. Provider-specific permission names differ; scope access to this bucket and test upload, download, delete, avatar, and larger multipart workflows before inviting users. Flare's dashboard folders organize database records and do not create a public directory listing in the bucket.

### Direct browser uploads to S3 (CORS)

When S3 storage is active, Flare's web uploader streams chunk parts directly from the browser to your bucket using short-lived presigned part URLs (up to **1 GiB** per part), keeping application memory and bandwidth out of the data path. To allow direct browser PUTs, add a CORS rule on your S3 bucket for your Flare origin (`NEXTAUTH_URL`) that allows `PUT` (and `OPTIONS` preflight) and exposes the `ETag` response header:

```json
[
  {
    "AllowedOrigins": ["https://files.example.com"],
    "AllowedMethods": ["PUT", "GET", "HEAD"],
    "AllowedHeaders": ["Content-Type"],
    "ExposeHeaders": ["ETag"],
    "MaxAgeSeconds": 3600
  }
]
```

If the bucket does not configure CORS or does not expose `ETag`, the browser automatically falls back to uploading parts through Flare's authenticated part route (`PUT /api/files/chunks/{uploadId}/part/{partNumber}`, up to **64 MiB** per part) for the rest of the tab session.

Thumbnail and other streamed reads keep the S3 response unread until their consumer starts reading, so response setup does not discard the image bytes. If an older build returns an empty `200` for a thumbnail, or the image optimizer returns `400` for it, update Flare and restart its replicas. Stored objects and credentials need no changes for this fix; follow [thumbnail troubleshooting](./troubleshooting#image-thumbnails-fail) if a preview remains broken.

Reading an object retries only inside the AWS SDK: up to five attempts in all, with a short backoff, for throttling, server errors, and dropped connections. A missing object is not retried, so its `404` answers at once. Earlier versions repeated each failed read up to five times on top of that, waiting 2 to 16 seconds between tries, so a missing object took about 30 seconds to answer and a failing bucket could receive 25 requests for one read.

### Connection pools and stream limits

On S3 storage, Flare splits traffic across three isolated keep-alive connection pools using explicit Node HTTP(S) agents so heavy reads and metadata bursts cannot starve uploads or deletes:

- **Streaming reads (`GetObject`):** up to **512** open sockets per process (up to 128 idle keep-alive sockets), a **10-second** connection timeout, a **30-second** per-attempt response-header timeout, a **45-second** overall deadline across up to five attempts until headers arrive, and an immediate **60-second** inactivity timeout attached directly to the response socket while streaming.
- **Object metadata (`HeadObject`):** up to **128** open sockets per process (up to 32 idle keep-alive sockets), a **10-second** connection timeout, a **15-second** per-attempt response-header timeout, and a **20-second** overall deadline across up to three attempts. Concurrent `HeadObject` size lookups for the same object share one in-flight S3 request.
- **Writes, deletes, and multipart calls (`PutObject`, multipart, `DeleteObject`, listing, copying):** up to **256** open sockets per process (up to 64 idle keep-alive sockets) that also govern `Expect: 100-continue` uploads, a **15-second** connection timeout, a **10-minute** response-header ceiling per request, and up to five attempts.

Each pool logs a socket-capacity warning (at most once every 15 seconds) if all its sockets are busy and at least twice its socket limit of additional requests stay queued for **5 seconds**. Active S3 operations and recorded historical S3 targets share one pooled client per bucket configuration, and replacing storage settings retires the old provider's idle keep-alive sockets without interrupting in-flight requests.

File-delivery routes (`/{userUrlId}/{filename}/raw`, `/api/files/{path}`, local downloads, full-original thumbnails, local avatars, oversized legacy favicons, local prepared exports, and live `/api/profile/export` archives) enforce two-stage per-process admission and strict stream cleanup on both S3 and local storage:

- **Pre-auth request admission:** each app process admits up to **768** concurrent in-flight file-delivery requests (**192** per client IP, with IPv6 addresses grouped by `/64` prefix) before querying PostgreSQL or storage. Excess requests answer `503 Service Unavailable` with `Retry-After: 1` and `Cache-Control: no-store`.
- **`HEAD` probes:** raw files, `/api/files/{path}`, unresized image thumbnails, local downloads, local avatars, versioned favicons, and local prepared exports return headers and `Content-Length` without opening a storage stream.
- **Per-process stream capacity:** once authorized, each app process serves up to **256** active storage-backed streams at once (**64** per identified account or normalized client IP) and queues up to **512** additional requests (**128** per requester) for up to **5 seconds** before acquiring object metadata or opening storage. Excess requests answer `503 Service Unavailable` with `Retry-After: 1` and `Cache-Control: no-store`. Requests without a trusted client-IP header still follow the global limits; keep your proxy's client-IP headers configured so per-requester fairness isolates busy clients.
- **Preparation, disconnect, idle, and slow-reader bounds:** opening a local file and recording a synchronous view or download count must finish within **30 seconds**, or the stream is closed and its slot freed. Active streams close immediately on client disconnect (including before response piping starts), after **60 seconds** without moving bytes, or if average throughput falls below **1 KiB/s** after **60 seconds**. Internal buffered readers (favicons, image resizing, upload type sniffing, and MCP file reads) also enforce per-chunk idle deadlines and always destroy their streams on exit, and mid-upload client disconnects on `POST /api/files` tear down the incoming parser stream and abort the storage write.
- **Hot-file view and download counters:** concurrent view and download increments for the same file share one coalesced database writer (at most one active `UPDATE` per file ID across views and downloads) while still failing and closing streams if the database write fails. Rejected (`404`, `416`, `503`) download requests do not increment the download count.
- **Non-blocking overload auditing:** `503` capacity-shedding responses never wait on per-request database inserts. They queue into the deferred batch audit writer and, once 2,000 events are waiting, roll into a single `system.overload_audit_summarized` summary event reporting the omitted count (`details.omitted`).

Earlier builds shared a single default 50-socket S3 pool across reads, metadata, and writes, opened a `GetObject` stream on `HEAD` probes, and did not attach the request abort signal or an idle timeout to file delivery streams. Under heavy video range seeking or `HEAD` traffic, abandoned streams could fill all 50 sockets and stall reads and uploads until the process restarted. Updating and restarting resolves this with no bucket or database changes.

### Private files and signed links

Keep uploaded file objects private. Flare checks file access before serving or redirecting to a signed URL. Ordinary S3 object and download links created by the current implementation generally last **six hours**; multipart part-upload URLs last **one hour**. A recipient who has an unexpired signed URL can continue using that URL until expiry, even if a later Flare permission change would deny a new request. Deleting the object removes the underlying bytes.

The S3 endpoint used in a signed URL must be reachable by users' browsers, not only by the app container. A private Docker service name is unsuitable for browser redirects. Preserve the exact signed hostname, path, and query when using a proxy in front of object storage.

[Link previews](/guide/embeds) of a video or audio file name the file's `/media` address instead of a signed URL. An app that plays the video asks Flare, which checks access and redirects to a URL signed at that moment, so the bytes still come from the bucket and a preview keeps playing after six hours. The endpoint must therefore also be reachable from the apps' servers, such as Discord's, over HTTPS. Earlier builds put the signed URL itself into the preview; messages posted then stop playing when it expires and need the link pasted again.

### Avatar compatibility

Current S3 avatar uploads request a `public-read` object ACL and use a public avatar URL. This differs from the private signed-link flow for ordinary files. Providers that reject ACLs, or buckets that block public ACLs, can reject avatar uploads even when normal file uploads work.

AWS S3's default bucket-owner-enforced mode disables ACLs. Plan for this compatibility constraint before selecting a bucket policy; do not make all file objects public to work around an avatar failure. Test the complete account/avatar flow on your chosen provider, or use local storage if its policy cannot support the current avatar behavior. [AWS Object Ownership and ACL behavior](https://docs.aws.amazon.com/AmazonS3/latest/userguide/about-object-ownership.html).

## Maximum upload size

The default maximum is **100 MB per file**. The setting supports **MB**, **GB**, or **TB** (using powers of 1024), or turn on **No limit** to remove the per-file cap altogether. It applies to every role, including Administrator and roles with quota bypass. Your reverse proxy and host may impose additional request limits; [align them](/hosting/reverse-proxy#align-all-upload-limits).

This limit is checked during upload and finalization. It does not shrink or remove files uploaded before you lower it.

Avatars don't use this setting. For every role, an avatar must be a PNG, JPEG, GIF, or WebP image of at most 2 MB, and Flare stops reading a larger upload rather than holding the whole request in memory, as earlier versions did for an avatar of any size. An avatar must also fit in the account's remaining quota, but its bytes aren't added to the account's recorded usage. Avatars uploaded before this limit existed stay as they are.

## Data exports

When someone chooses **Export all data** in [Profile](/guide/account#export-your-data), a background worker in the app builds their ZIP and writes it to the instance's current storage, beside the uploads: `uploads/.exports/<export>-<run>.zip` on local storage, and the key `.exports/<export>-<run>.zip` in the S3 bucket. Each run of an export writes its own ZIP, so a worker that stalled and was taken over can never write into the ZIP of the one that replaced it. Exports don't count toward the account's quota, but they do take space while they are kept, about as much as the account's files, so leave room for the largest account you expect to export.

<Screenshot src="/screenshots/data-export/settings-export-lifetime.png" alt="File storage card in Settings Storage with Storage provider set to Local storage, Maximum upload size 100 MB, and Keep finished data exports for set to 3 days, above the note Exports use storage space until they are deleted, but don't count toward quotas" caption="The export lifetime sits under the maximum upload size." />

**Settings → Storage → Keep finished data exports for** sets how long a finished export stays downloadable: 1 hour, 1 day, 3 days (the default), 7 days or 30 days. Through [MCP](/api/mcp) or the settings API it can be any whole number of hours from 1 to 720. A change applies to exports that finish afterward; exports already finished keep the time they were given. Once the time runs out, new download requests fail, including a browser's requests to resume one; a download already in progress may finish. Flare checks for expired exports every minute and queues their ZIPs on the same durable cleanup queue as deleted files, which then deletes the bytes; a storage outage delays the deletion rather than losing it.

What to expect:

- **Every app process runs the worker** and builds one export at a time, so a replica count of three builds up to three exports at once. Each export reads its files one at a time and never holds a file or the archive in memory. While it runs, it keeps the file list for `user-data.json` in the system temporary directory (a few hundred bytes per file, plus any OCR text) and deletes it when the export ends; a process that starts deletes any left by one that stopped mid-export. A slow upload to storage slows the reads from it, so file contents never pile up in memory. What an export holds is a few megabytes of ZIP buffers, about a hundred bytes per file for the ZIP's index and file names, and on S3 up to about 64 MB of upload parts (a single larger part for exports over about 560 GB: roughly 120 MB per TB).
- **Progress is saved to the database every second.** The export page reads it from there, so it works whichever replica answers.
- **A stopped app picks up where it left off.** An export whose process stopped, as in a restart or upgrade, is started again from the beginning by any process about two minutes later. A run that fails because storage errors is tried again after 30 seconds, up to three tries in all, before the owner sees that it failed. Only a file missing from storage is skipped and listed in the ZIP; an outage or a refused read fails the try instead, so an outage never produces an export with files quietly left out. So does a file stored on a bucket the saved settings no longer reach, for example after the bucket name changed: restore the settings or [reconcile the copied files](#reconcile-copied-object-metadata), then the owner can choose **Try again**. On AWS, S3 reports a missing object as missing only to credentials with `s3:ListBucket` on the bucket; without it a missing file reads as access denied, which fails the export, and the log names the file (`Storage failed reading a file for a data export`, with its `fileId`). A run that can't reach the database to renew its claim stops itself before another process may take the export over. A run that makes no progress for 10 minutes, counting files read and bytes sent to storage, fails that try, so a storage or database request that stopped answering can't hold a worker for good. A stopped run also stops renewing its claim, so even a storage call that never returns can't keep the export from being taken over. On local storage, a ZIP write the volume never answers is left behind rather than waited for, and the ZIP's follow-up deletion removes the file later. Until the volume answers, each local call a stopped export gave up on, whether writing the ZIP or reading a file into it, keeps one of Node's file system threads busy (four by default, set with `UV_THREADPOOL_SIZE`). So while one is outstanding for more than two seconds, that process starts no other export write or local read: the try fails and is retried later. An export has at most two local calls running at once, its ZIP write and one file read, and cleanup runs one local delete at a time, so on a hung volume the export and cleanup workers together hold at most three of those threads in a process, as long as the system temporary directory, where an export keeps its file list, is on another volume (it is in the Docker image). Requests on the same volume, such as downloads, uploads and previews, aren't limited this way and can still wait on it. Fix or remount the volume and restart the app. On S3, an upload that doesn't stop within 30 seconds of being cancelled is abandoned, and the process deletes the ZIP if S3 completes it later anyway. The run renews its claim once more before the final database save, which gets up to three tries of 25 seconds and gives up before the claim runs out.
- **On S3**, the ZIP is uploaded in parts while it is built, with parts large enough for the account's size, and is downloaded from a signed URL valid for six hours, or until the export expires if that is sooner. The signed URL asks S3 to send the ZIP with `Cache-Control: private, no-store`. Someone who loses access to exports can still use a signed URL Flare already gave them until it expires. On local storage, Flare serves it with byte ranges so a download can resume, and writes each ZIP readable only by the user Flare runs as (`0600`, in a `.exports` folder set to `0700` where Flare owns it).
- **Cancelled and deleted accounts.** Cancelling an export, or deleting the account, removes the ZIP. One a worker is still writing is deleted shortly after the worker's two-minute claim runs out, by when the worker has stopped. On S3, the deletion also aborts any multipart upload a stopped process left for that ZIP, where the service can list them, so its parts don't linger in the bucket. Tidying those uploads and deleting the ZIP each get 30 seconds; a deletion S3 doesn't answer in time is tried again later. A ZIP can still land after that deletion: a write S3 completed after the run gave up on it, or a process frozen for minutes (a paused VM, for example). So every ZIP a worker may still have been writing, whether its export was cancelled, its try failed, another process took it over or the account was deleted, is queued for deletion once more a day later, on the storage it was written to, which covers writes that land within a day. Flare only deletes ZIPs it recorded writing, so another installation sharing the bucket is never touched. Like [account cleanup](#changing-backend-or-bucket), these deletions run while Flare's saved settings still reach that storage: one on an S3 bucket the settings no longer match waits until they do. On S3, a lifecycle rule that aborts incomplete multipart uploads after a day also removes the parts of uploads that never finished. On a bucket with versioning turned on, deleting a ZIP only hides it behind a delete marker and the old version keeps its space: add a rule that permanently removes noncurrent versions under `.exports/` after a day.
- **Backups** don't need `uploads/.exports` or `.exports/`: everything in it can be exported again.

Switching storage between local and S3 doesn't move finished exports. They stay downloadable from where they were written while that storage's settings still reach it, and are deleted from there when they expire.

## User quotas

Quotas are **disabled by default**. Turn on **User quotas** in **Settings → Storage** to apply a shared per-user allowance; its starting value is **10 GB**. The **Data quota per user** field and its MB/GB unit can be edited only while **User quotas** is on. Under it, the card says **Applies to everyone except users with “Bypass storage quota”.**, with **Manage roles** for someone who has `roles.manage`. Each account's recorded storage usage is checked against that allowance unless its roles grant `quotas.bypass` or Administrator. Grant quota bypass independently of administration when appropriate.

This is one default quota for accounts without bypass. Flare does not currently expose separate per-account or per-role numeric quota values, shared group quotas, or reserved disk capacity. If you lower the allowance below a user's existing usage, their files remain, but further uploads are blocked until enough space is freed or the limit is raised.

## Archive processing

**Browsing and entry previews read only the bytes they need.** Listing a ZIP reads its central directory from the end of the file; listing a TAR reads member headers and skips their data; opening an entry reads that entry. They use ranged reads from the stored file: positional reads on local storage, and HTTP `Range` requests (`GetObject` with a byte range) on S3. Nothing is copied to temporary disk. On S3, each archive opening costs a size lookup plus a few small range requests for a ZIP, and one range request per member header that isn't already within the last 512 KiB read for a TAR. A TAR with many large members is therefore slower to list from S3 than from local storage.

TAR.GZ/TGZ and GZIP files are compressed as one stream, so the first listing decompresses the whole file once on the application server. This takes CPU time roughly proportional to the uncompressed size, and on S3 it downloads the whole object once. During that pass Flare records up to 256 resume points of 32 KiB each (at most 8 MiB per archive), so later entry reads decompress only from the nearest point; a file made of several GZIP members, such as one written by `bgzip` or joined with `cat`, also gets resume points at member starts, and a read that crosses from the first member into the next continues from that member's start. Listing stops after **2 minutes** or **64 GiB** of uncompressed data and keeps the entries found. Entry reads of deflated ZIP members decompress from the start of that member. Reaching a position decompresses and discards at most **1 GiB**: a deeper byte range is answered with the whole entry, and an entry that starts deeper than that past its resume point returns `413`. Decompression and ZIP directory parsing run on the application's main thread and pause about every 1 MiB of output or 2,000 directory entries, so other requests keep being served during a large listing.

A listing stops early, with a notice, if it would use more than about **64 MiB** of memory. Finished listings stay in an in-memory cache of about **128 MiB** per process, shared by all accounts and share pages that read the same stored archive; the oldest are evicted first. A restart, or a change to the file's name, stored path, or storage target, starts a fresh listing. Up to two listings are read at once per process, with up to 32 more archives waiting, and one account or IP address can have at most four unfinished listings that it started; concurrent requests for the same archive share one read, and an unfinished listing that no browser is waiting for is stopped after 30 seconds. A listing that fails is remembered for 30 seconds, so retries get the same error without reading the archive again. Progress polls check access with ordinary database reads; finished listings and entry reads recheck it under the same locks as role and file changes. Entry responses stream directly from storage, up to 64 at once per process and 8 per account or IP address, with no total duration limit. A client disconnect stops the read, including any decompression toward a requested position, and a response that sends nothing for 60 seconds, whether nobody reads it or storage stopped sending data, is closed so it can't hold a slot. That includes a storage request that never answers partway through a response. `HEAD` requests don't send the entry; with `disposition=inline` they read its first 4,100 bytes to detect the media type. Preparing a response, which includes opening storage and reading responses of up to 512 KiB, has a 60-second deadline and fails with `504` when storage is too slow, and a listing read that stalls entirely is stopped 60 seconds after its two-minute budget, freeing its slot even if the storage call never returns.

**Extraction and creation still stage files.** They work in a private `flare-archive-*` directory under the operating system's temporary directory, so keep room for the compressed source, expanded members, and generated output as well as other uploads in progress. Normal completion, failure, or cancellation removes that workspace. A process crash or failed removal can leave temporary files. Inspect the warning logs and, with every process using that temporary mount stopped, remove only identified abandoned workspaces. These files are temporary processing copies, not a replacement for the stored source files. At most two extraction or creation operations run per process, one per account, within a 120-second deadline; their [fixed limits](../guide/archives#supported-sizes-and-formats) apply regardless of upload settings.

Archive reads honor a file's recorded storage target. Historical files without a recorded target use the active provider. Raw links, downloads, and thumbnails always read from the active provider, whatever target a file records. A recorded target that is unavailable or conflicts with the current S3 configuration causes a conflict response instead of reading another bucket. Restore matching configuration or follow the [verified storage migration procedure](#changing-backend-or-bucket); do not clear provenance metadata to bypass it.

Anonymous share pages can start listings, so the per-process limits above bound that work too. Shared listing requests are limited to 120 and shared entry requests to 600 per IP per minute per process. Shared requests read at most 16 KiB under a separate five-second deadline, with up to 32 pending body reads per process. Header/origin and IP-rate checks run first; strict body validation and file authorization finish before any archive data is read. A full body-read pool returns `429` with `Retry-After: 5`; a stalled body returns `408`. These are process limits, not a distributed queue or rate budget across replicas.

Previews of protected shared archives use a short-lived unlock cookie signed with a key derived from `NEXTAUTH_SECRET`. Set the same stable secret on every replica, as [authentication already requires](./configuration). Without it, each process uses a random key, so unlocks stop working after a restart or on another replica and visitors have to reload the share page.

Reverse proxies must pass `Range` request headers and `206 Partial Content` responses through unchanged for video and audio seeking and for text previews, as they already do for ordinary video files. Response buffering does not break previews but delays their first bytes. A slow TAR.GZ listing is served by short polling requests rather than one long request, so ordinary proxy timeouts do not cut it off.

The shared-read rate budget resets when the process restarts. Client identification uses `X-Real-IP`, then the first `X-Forwarded-For` entry, skipping values that are not addresses; requests with neither share one budget. Keep the application behind a trusted proxy that replaces incoming client-IP headers, as described in [client addresses and rate limits](./reverse-proxy#client-addresses-and-rate-limits).

Extracting adds new file records and storage bytes while retaining the original archive. Creating an archive adds one new file while retaining all selected source files. Outputs default to private/no expiration, without inheriting the account’s default profile. An explicitly selected owned profile instead supplies sharing, tags, expiration, naming, and share style; its current permissions, revision, and effective inherited settings are checked before publication. Changing an inherited account or instance default can return `409` and require the user to review the refreshed profile summary. The normal account quota and maximum output-file size apply; quota bypass does not remove fixed archive limits. Failed operations do not publish partial output sets. Archive creation is not a backup or storage migration: preserve the database, stored files, and secrets using the [backup procedure](./maintenance).

If output objects were written before a failure, their uncommitted paths are queued for the existing [storage deletion worker](./maintenance#account-storage-cleanup) using the recorded destination target. Bytes can remain until that worker succeeds. A database failure that prevents queuing is logged and requires operator reconciliation; atomic publication of file records is not a promise that every failed storage write disappears immediately.

Archive requests and published file/folder changes can appear in the [instance audit log](/admin/audit). Archive names and opened member paths are sensitive operational metadata, even when outputs are private. Each entry request records an audit event, so watching a long video inside an archive can add several. These records use the existing best-effort audit storage and retention rules; a successful entry response does not prove that the later stream reached the recipient completely.

## Changing backend or bucket

::: warning A settings change does not move your files
While a different provider is selected but not yet saved, **Settings → Storage** says **Files already uploaded are not moved. Copy them to the new storage first, or they stop opening.** Its **How to move files** link opens this section.

There is one active storage provider for ordinary file reads and individual file deletion. New file records also retain the actual upload-time target for account cleanup; that metadata does not automatically serve files across multiple backends. Switching from local to S3, between buckets, or back again requires migrating the bytes and reconciling their storage metadata.
:::

Plan a maintenance window:

1. Take a database backup and a complete file backup.
2. Pause account deletions and let [pending account-cleanup jobs](/hosting/maintenance#account-storage-cleanup) finish against the original backend. Confirm the queue is empty before switching its identity or removing the original uploads volume.
3. Pause uploads and stop application writes while copying data.
4. Copy every object, including avatars and favicon, preserving relative keys. Leave out `uploads/.exports/` (the S3 key prefix `.exports/`): finished data exports stay on the storage they were written to until they expire, and a copy would be one Flare never deletes. A database path such as `uploads/abc/image.png` maps to local `/app/uploads/abc/image.png` and S3 key `abc/image.png`.
5. Compare object counts, sizes, and representative checksums. Preserve appropriate content types and avatar access behavior. Copying bytes outside Flare does not update `File.storageTarget` or the account's `avatarStoragePath`/`avatarStorageTarget`. Record which verified copy is authoritative and [reconcile the affected metadata](#reconcile-copied-object-metadata) as part of the migration; otherwise later cleanup still follows the original target and can leave the new copy behind. Retain an inventory of old copies for separate retirement after verification.
6. Change the stored provider/bucket configuration and test before reopening access. Every app process, replicas included, uses the new settings from its next storage operation; earlier versions needed a restart of every process that didn't save the change.
7. Keep the old files and backup until the migrated installation is verified.

Account-cleanup jobs preserve each object's recorded upload target, even when storage settings changed before the account was deleted. Older records with no reliable target remain unresolved for operator reconciliation. Local jobs continue against the local volume after a switch to S3. S3 jobs wait when the saved bucket, region, endpoint, or path-style setting differs from their recorded target; changing the active provider alone does not cancel them. Spaces around a saved value don't count as a difference: setup and **Settings → Storage** trim them, and files, avatars, and cleanup jobs recorded while a value had them still match. Restore matching settings during planned maintenance to resume pending work.

There is no built-in cross-provider migration wizard. Changing credentials or backend during a chunked upload can invalidate that upload; ask users to start it again after maintenance. See [backup and restore](/hosting/maintenance) for preserving the database/file relationship.

### Reconcile copied-object metadata

Keep every application writer and cleanup worker stopped while reconciling a storage move, and retain a database backup. For a file whose copied bytes have been verified, update only its inspected ID and unchanged stored path. This example records a verified local destination:

```sh
docker compose exec -T db psql -U flare -d flare \
  -v ON_ERROR_STOP=1 \
  -v file_id='VERIFIED_FILE_ID' \
  -v file_path='uploads/VERIFIED_OBJECT_PATH' \
  -v storage_target='{"provider":"local"}' <<'SQL'
UPDATE "File"
SET "storageTarget" = :'storage_target'::jsonb
WHERE id = :'file_id' AND path = :'file_path'
RETURNING id, path, "storageTarget";
SQL
```

For S3, use the complete verified [target JSON](/hosting/maintenance#resolve-an-unknown-storage-target), including provider, bucket, region, endpoint, and path style. Confirm exactly the intended row is returned. A broader migration needs a verified per-object manifest; assigning all historical records to the currently selected provider does not establish their origin.

An avatar also has `User.avatarStoragePath` and `User.avatarStorageTarget`. Reconcile those only for the verified account and object. These fields do **not** rewrite its displayed `image` URL: an old S3 public URL can still point to the old bucket. Uploading the avatar again through Profile after migration publishes a fresh URL and records its new target. Track any previous copies separately; each file or avatar records one authoritative target, not every backup or migration copy.
