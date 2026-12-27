---
description: Choose local or S3-compatible storage, configure limits and quotas, and understand provider changes and signed links.
---

# Storage, limits, and quotas

Choose a storage backend during setup or under **Settings → Storage**. Changing this section requires `settings.storage`; navigating Settings also uses `settings.read`. This controls where file bytes live. PostgreSQL remains required for both backends.

<Screenshot src="/screenshots/preferences/settings-storage.png" alt="Flare Storage settings showing the storage provider and upload limits" caption="Storage and quota controls live together in Settings." />

Session records, login history, and [audit events](/admin/audit) are stored in PostgreSQL, independently of local/S3 file bytes. They do not count toward a user's uploaded-file quota. Monitor database growth and preserve these records in [backups](./maintenance#make-a-consistent-local-backup); deleting an uploaded object does not remove its historical audit metadata.

## Local storage

Local storage writes beneath the application's `uploads` directory: **`/app/uploads` in the official container**. Mount a persistent volume there. The app runs as UID/GID `1001`; its entrypoint prepares upload-directory ownership on startup. Every upload has a folder of its own, `uploads/<account>/<id>`, which is deleted with its file. Folders that earlier versions left empty do no harm. To remove them, stop Flare and run `find /path/to/uploads -mindepth 2 -maxdepth 2 -type d -empty -delete`.

Use local storage when one server has enough disk and you want the fewest moving parts. File previews and downloads stream through the Flare app, so server disk speed and network bandwidth influence transfers. The app supports range reads for media seeking.

A large upload arrives in parts, up to **1 GiB** each. Usually each part streams straight to its place in the finished file, which waits in `uploads/.parts` until the last one is there and then moves to its name. This needs the file's size in free space once, on the uploads volume. If a part arrives with more or fewer bytes than its `Content-Length`, Flare rejects it without changing neighboring parts. A read error on a part you sent again stops completion so it can be retried with the replacement bytes. Parts of uneven sizes, and parts sent again after the app stopped in the middle of them, wait beside the file and are copied at the end, which takes longer and up to twice the space. The temporary directory `/app/tmp` is separate and only holds a small file for each upload in progress. It must be writable. A new container starts without those files, so people start uploads that were in progress again.

Cancelling a large upload ends its session immediately. Flare deletes the parts then, and retries if storage was unavailable. The cleanup sweep runs when the app starts and every hour. It also removes uploads left unfinished for **24 hours** of inactivity and deletes what is left in `uploads/.parts` of uploads whose `/app/tmp` file is gone, a day after their last part. Backups don't need `uploads/.parts`. Personal [data exports](/guide/account#export-your-data) don't use it: they read each file from storage straight into the ZIP, one at a time, and write the ZIP to storage as described under [Data exports](#data-exports).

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

Setup and **Settings → Storage** check S3 settings the same way: the bucket, region, access key ID, and secret access key are required, and a custom endpoint must be an HTTP or HTTPS URL. Settings adds `https://` to an endpoint typed without a scheme, as before. It checks the values as they will be saved, so a key field left blank keeps the saved key, but only for the same destination. Changing the bucket, region, custom endpoint or path style, or switching storage to S3 while keys are saved, needs both keys entered again; otherwise the save answers `400` with **Enter the access key ID and secret access key again…** and changes nothing. Saved keys are never sent to a destination they were not saved for, which matches what [agents](../api/mcp) already had to do. A value of the wrong type, such as a number for the bucket, still answers `400` from the settings check. A save that fails the check answers `400` with the missing or invalid value, for example **Bucket name is required**, and saves nothing. Neither check connects to the bucket.

Flare stores files only where the saved settings say. If the saved S3 settings can't be used, for example ones an earlier version saved incomplete, uploads, downloads, and previews fail instead of using local storage, and each app process logs `Storage is unavailable until its settings are fixed` with the missing value once, until the settings change. Complete or correct them under **Settings → Storage**. Earlier versions quietly fell back to local storage. Files they wrote that way are on the app's local `uploads` volume; copy them to the bucket as described under [changing backend or bucket](#changing-backend-or-bucket).

The credential needs the object operations Flare uses: read, write, delete, object metadata, and multipart upload/list-parts/complete/abort. If the list of parts is unavailable or the bucket sends a partial list without a valid continuation marker, Flare leaves the parts in place so you can retry [completion](../api/files#chunked-uploads) when storage is available again. Once S3 joins an upload, it forgets the individual parts. Flare records the join in the session so a database outage can be retried without joining the parts a second time. Flare aborts a multipart upload when someone cancels it, and the hourly sweep aborts ones left unfinished for **24 hours** of inactivity. If the bucket is unavailable, the sweep retries cleanup against the original bucket while the session file remains in `/app/tmp`. A bucket lifecycle rule that aborts incomplete multipart uploads after a day or two is still a sensible safety net, for an app stopped mid-upload. Bucket listing and copying are used by storage-level folder operations. Provider-specific permission names differ; scope access to this bucket and test upload, download, delete, avatar, and larger multipart workflows before inviting users. Flare's dashboard folders organize database records and do not create a public directory listing in the bucket.

### Direct browser uploads to S3 (CORS)

When S3 storage is active, Flare's web uploader streams chunk parts directly from the browser to your bucket using short-lived presigned part URLs (up to **1 GiB** per part), keeping application memory and bandwidth out of the data path. A file sent in one request, as ShareX and scripts do, streams through Flare, which checks its type on the way and doesn't read it back. To allow direct browser PUTs, add a CORS rule on your S3 bucket for your Flare origin (`NEXTAUTH_URL`) that allows `PUT` (and `OPTIONS` preflight) and exposes the `ETag` response header:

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

Reading an object retries only inside the AWS SDK: up to five attempts in all, with a short backoff, for throttling, server errors, and dropped connections. A missing object is not retried, so its `404` answers at once.

### Connection pools and stream limits

On S3 storage, each app process keeps separate connections for reads and for writes, so heavy reads can't hold up uploads or deletes:

- **Reads (`GetObject` and `HeadObject`):** up to **512** connections. S3 gets **30 seconds** per attempt to start answering a read, and **45 seconds** over all attempts. A size lookup (`HeadObject`) gets **15 seconds** per attempt and **20 seconds** in all. Sending a file takes one `GetObject`; Flare looks up the size first only for a range counted from the end of the file, or when the answer states no length.
- **Writes, deletes, multipart calls, and listing:** up to **256** connections. One request gets **10 minutes** until S3 answers it.

Both make up to five attempts, wait up to **10 seconds** for a connection to open, and drop one that moves no bytes for about **60 seconds**, also in the middle of an answer. An S3-compatible service that takes longer than that to finish a multipart upload must keep sending whitespace, as Amazon S3 does. Flare logs a warning, at most every 15 seconds, when all connections of a kind are busy and at least twice as many requests are waiting for one.

Active S3 operations and recorded historical S3 targets share the same connections per bucket configuration. When storage settings change or switch back to local disk, the retired provider is evicted from the shared cache, closes its currently idle keep-alive sockets, and stops keeping newly freed sockets alive, allowing in-flight requests to finish cleanly while future lookups create a fresh keep-alive pool.

File-delivery routes (`/{userUrlId}/{filename}/raw`, `/api/files/{path}`, downloads, thumbnails, avatars, `/api/favicon`, local prepared exports, and live `/api/profile/export` archives) enforce two-stage per-process admission and strict stream cleanup on both S3 and local storage (MCP file transfers at `/api/mcp/transfer/{ticket}` share the Stage B stream gate and idle guards):

- **Pre-auth request admission:** each app process admits up to **768** concurrent in-flight file-delivery requests (**192** per client IP, with IPv6 addresses grouped by `/64` prefix) before querying PostgreSQL or storage. Excess requests answer `503 Service Unavailable` with `Retry-After: 1` and `Cache-Control: no-store`, and leave a warning in the application log instead of an audit event.
- **`HEAD` probes:** raw files, `/api/files/{path}`, unresized image thumbnails, local downloads, avatars, versioned favicons, local prepared exports, and live `/api/profile/export` return headers without opening a storage stream or building an archive.
- **Per-process stream capacity:** once authorized, each app process serves up to **256** active storage-backed streams at once (**64** per identified account or normalized client IP) and queues up to **512** additional requests (**128** per requester) for up to **5 seconds** before acquiring object metadata or opening storage (live `/api/profile/export` finishes its bounded account/storage lookup first so cancelled exports never hold download slots). Excess requests answer `503 Service Unavailable` with `Retry-After: 1` and `Cache-Control: no-store`. Requests without a trusted client-IP header still follow the global limits; keep your proxy's client-IP headers configured so per-requester fairness isolates busy clients.
- **Preparation, disconnect, idle, and slow-reader bounds:** size lookups, opening local files, and export preparation each have a **30-second** deadline, and a response waits at most **1 second** for its view or download to be saved, so a stalled local volume or database cannot hold admission or stream slots indefinitely. Active streams close immediately on client disconnect (including before response piping starts), after **60 seconds** without moving bytes, or if average throughput falls below **1 KiB/s** after **60 seconds**, rejecting pending reads even if an unresponsive local filesystem callback never returns (the underlying OS descriptor and file system thread still finish only once the OS returns). Internal buffered readers (favicons, image resizing, upload type sniffing, and MCP byte reads) enforce independent per-chunk idle deadlines and byte caps and always destroy their streams on exit, and mid-upload client disconnects or size-limit aborts on `POST /api/files` tear down incoming parser streams, abort the storage write, wait up to 10 seconds for the write to settle before cleaning up uncommitted bytes, and schedule a follow-up cleanup if a delayed write settles after that window.
- **Local files on Bun:** after the checks above, Flare opens the file to make sure it can be read, counts the view, and checks once more that the file still exists. Then it hands the file to Bun, which sends it with its `Content-Length` and stops when the visitor disconnects. Such a transfer no longer holds one of the stream slots, and a reader that stops reading is disconnected by Bun's **120-second** idle timeout instead of the 60-second inactivity and 1 KiB/s rules, which still apply to S3 bodies and archive entries that stream.
- **Bodies read into memory on Bun:** on S3, a whole file or range of up to **8 MiB** is read into memory before Flare answers, so Bun sends it with its `Content-Length`, at `/raw`, `/api/files/{path}`, and MCP transfer URLs. An archive entry or range of up to 8 MiB is read the same way on any storage. Each process holds at most **64 MiB** of these bodies at once, counting each one from when Flare starts reading it until the visitor has all of it or disconnects. Reading a body from S3 takes about as much memory again until it is freed: with 64 downloads of 8 MiB at once, a process peaked about 160 MiB higher than when every body streamed. A body that doesn't fit, or that takes more than **1 second** to read, streams in chunks without a length instead of waiting; so does every larger body. One that took too long still counts until the visitor has all of it, because the part already read is sent from memory first. Once read, a body no longer holds a stream slot, and Bun's 120-second idle timeout disconnects a reader that stops reading, as for local files.
- **View, download and click totals:** each app process saves them in groups. What is counted while one write runs goes out in the next, for all files together, on [up to two connections of their own](/hosting/configuration#database-connections). A response waits for that write, so the new total shows right away, but PostgreSQL doesn't wait for the disk: if PostgreSQL or its machine crashes, the counts of about the last second can be lost. If the database is slow, failing, restarting, or has that file or link locked, the visitor gets the file anyway and Flare keeps the count in memory and tries again until it is saved. Killing Flare loses the counts still in memory; stopping it waits up to 5 seconds for them. A write that PostgreSQL never confirms, usually because its connection breaks, isn't tried again: it may have been saved, and nothing is counted twice. The log then has `May have lost some views and downloads`, or `clicks`. A total stops at 2,147,483,647. Rejected (`404`, `416`, `503`) local downloads do not increment the download count; on S3, `/api/files/{id}/download` counts and redirects (`302`) to a signed URL without checking object existence first.

### Private files and signed links

Keep uploaded file objects private. Flare checks file access before serving or redirecting to a signed URL. Ordinary S3 object and download links created by the current implementation generally last **six hours**; multipart part-upload URLs last **one hour**. A recipient who has an unexpired signed URL can continue using that URL until expiry, even if a later Flare permission change would deny a new request. Deleting the object removes the underlying bytes.

The S3 endpoint used in a signed URL must be reachable by users' browsers, not only by the app container. A private Docker service name is unsuitable for browser redirects. Preserve the exact signed hostname, path, and query when using a proxy in front of object storage.

[Link previews](/guide/embeds) of a video or audio file name the file's `/media` address instead of a signed URL. An app that plays the video asks Flare, which checks access and redirects to a URL signed at that moment, so the bytes still come from the bucket and a preview keeps playing after six hours. The endpoint must therefore also be reachable from the apps' servers, such as Discord's, over HTTPS. Earlier builds put the signed URL itself into the preview; messages posted then stop playing when it expires and need the link pasted again.

### Avatar compatibility

Keep the bucket private. Flare uploads avatars without requesting a public ACL and reads them with its storage credentials. Anyone with the Flare avatar link can still see the picture. The browser requests `/api/avatars/{filename}` directly from Flare, so no bucket URL needs to stay valid.

On upgrade, Flare replaces direct S3 image URLs that match the account's recorded S3 avatar path, including URLs with a query string. This changes neither the object nor its existing ACL. If an older picture has no recorded path or still points at the bucket, [upload it again](/guide/account#update-your-name-and-avatar). Check the configured bucket and read permissions if the Flare URL fails.

## Maximum upload size

The default maximum is **100 MB per file**. The setting supports **MB**, **GB**, or **TB** (using powers of 1024), or turn on **No limit** to remove the per-file cap altogether. It applies to every role, including Administrator and roles with quota bypass. Your reverse proxy and host may impose additional request limits; [align them](/hosting/reverse-proxy#align-all-upload-limits).

This limit is checked during upload and finalization. It does not shrink or remove files uploaded before you lower it.

Avatars don't use this setting. For every role, an avatar must be a PNG, JPEG, GIF, or WebP image of at most 2 MB, and Flare stops reading a larger upload rather than holding the whole request in memory. An avatar must also fit in the account's remaining quota, but its bytes aren't added to the account's recorded usage. Avatars uploaded before this limit existed stay as they are.

## Data exports

When someone chooses **Export all data** in [Profile](/guide/account#export-your-data), a background worker in the app builds their ZIP and writes it to the instance's current storage, beside the uploads: `uploads/.exports/<export>-<run>.zip` on local storage, and the key `.exports/<export>-<run>.zip` in the S3 bucket. Each run of an export writes its own ZIP, so a worker that stalled and was taken over can never write into the ZIP of the one that replaced it. Exports don't count toward the account's quota, but they do take space while they are kept, about as much as the account's files, so leave room for the largest account you expect to export.

<Screenshot src="/screenshots/data-export/settings-export-lifetime.png" alt="File storage card in Settings Storage with Storage provider set to Local storage, Maximum upload size 100 MB, and Keep finished data exports for set to 3 days, above the note Exports use storage space until they are deleted, but don't count toward quotas" caption="The export lifetime sits under the maximum upload size." />

**Settings → Storage → Keep finished data exports for** sets how long a finished export stays downloadable: 1 hour, 1 day, 3 days (the default), 7 days or 30 days. Through [MCP](/api/mcp) or the settings API it can be any whole number of hours from 1 to 720. A change applies to exports that finish afterward; exports already finished keep the time they were given. Once the time runs out, new download requests fail, including a browser's requests to resume one; a download already in progress may finish. Flare checks for expired exports every minute and queues their ZIPs on the same durable cleanup queue as deleted files, which then deletes the bytes; a storage outage delays the deletion rather than losing it.

What to expect:

- **Every app process runs the worker** and builds one export at a time, so a replica count of three builds up to three exports at once. Each export reads its files one at a time and never holds a file or the archive in memory. While it runs, it keeps the file list for `user-data.json` in the system temporary directory (a few hundred bytes per file, plus any OCR text) and deletes it when the export ends; a process that starts deletes any left by one that stopped mid-export. A slow upload to storage slows the reads from it, so file contents never pile up in memory. What an export holds is a few megabytes of ZIP buffers, about a hundred bytes per file for the ZIP's index and file names, and on S3 up to about 64 MB of upload parts (a single larger part for exports over about 560 GB: roughly 120 MB per TB).
- **Progress is saved to the database every second.** The export page reads it from there, so it works whichever replica answers.
- **A stopped app picks up where it left off.** An export whose process stopped, as in a restart or upgrade, is started again from the beginning by any process about two minutes later. A run that fails because storage errors is tried again after 30 seconds, up to three tries in all, before the owner sees that it failed. Only a file missing from storage is skipped and listed in the ZIP; an outage or a refused read fails the try instead, so an outage never produces an export with files quietly left out. So does a file stored on a bucket the saved settings no longer reach, for example after the bucket name changed: restore the settings or [reconcile the copied files](#reconcile-copied-object-metadata), then the owner can choose **Try again**. On AWS, S3 reports a missing object as missing only to credentials with `s3:ListBucket` on the bucket; without it a missing file reads as access denied, which fails the export, and the log names the file (`Storage failed reading a file for a data export`, with its `fileId`). A run that can't reach the database to renew its claim stops itself before another process may take the export over. A run that makes no progress for 10 minutes, counting files read and bytes sent to storage, fails that try, so a storage request that stopped answering can't hold a worker for good. A stopped run also stops renewing its claim, so even a storage call that never returns can't keep the export from being taken over. On local storage, a ZIP write the volume never answers is left behind rather than waited for. Until the volume answers, each call a stopped export gave up on, and each download, upload and preview on the same volume, can keep one of Bun's file system threads busy. Fix or remount the volume and restart the app. On S3, an upload that doesn't stop within 30 seconds of being cancelled is abandoned, and the process deletes the ZIP if S3 completes it later anyway. If the finished ZIP can't be recorded in the database, that try fails too and the export is built again.
- **On S3**, the ZIP is uploaded in parts while it is built, with parts large enough for the account's size, and is downloaded from a signed URL valid for six hours, or until the export expires if that is sooner. The signed URL asks S3 to send the ZIP with `Cache-Control: private, no-store`. Someone who loses access to exports can still use a signed URL Flare already gave them until it expires. On local storage, Flare serves it with byte ranges so a download can resume, and writes each ZIP readable only by the user Flare runs as (`0600`, in a `.exports` folder set to `0700` where Flare owns it).
- **Cancelled and deleted accounts.** Cancelling an export, or deleting the account, removes the ZIP. One a worker is still writing is deleted shortly after the worker's two-minute claim runs out, by when the worker has stopped. On S3, the deletion also aborts any multipart upload a stopped process left for that ZIP, where the service can list them, so its parts don't linger in the bucket. Tidying those uploads and deleting the ZIP each get 30 seconds; a deletion S3 doesn't answer in time is tried again later. A ZIP can still land after that deletion, for example when a hung volume answers again or a paused VM continues. It then stays in `.exports/` until you remove it: the [storage scan](/admin/maintenance#storage-integrity-scan) lists it under **Orphaned objects** once it is a day old. Automatic export cleanup only deletes ZIPs this installation recorded writing. Manual orphan cleanup checks this database alone. If two installations share a bucket, it can delete the other installation’s exports once they are a day old. Give each installation its own bucket. Like [account cleanup](#changing-backend-or-bucket), these deletions run while Flare's saved settings still reach that storage: one on an S3 bucket the settings no longer match waits until they do. On S3, a lifecycle rule that aborts incomplete multipart uploads after a day also removes the parts of uploads that never finished. On a bucket with versioning turned on, deleting a ZIP only hides it behind a delete marker and the old version keeps its space: add a rule that permanently removes noncurrent versions under `.exports/` after a day.
- **Backups** don't need `uploads/.exports` or `.exports/`: everything in it can be exported again.

Switching storage between local and S3 doesn't move finished exports. They stay downloadable from where they were written while that storage's settings still reach it, and are deleted from there when they expire.

## User quotas

Quotas are **disabled by default**. Turn on **User quotas** in **Settings → Storage** to apply a shared per-user allowance; its starting value is **10 GB**. The **Data quota per user** field and its MB/GB unit can be edited only while **User quotas** is on. Under it, the card says **Applies to everyone except users with “Bypass storage quota”.**, with **Manage roles** for someone who has `roles.manage`. Each account's recorded storage usage is checked against that allowance unless its roles grant `quotas.bypass` or Administrator. Grant quota bypass independently of administration when appropriate.

This is one default quota for accounts without bypass. Flare does not currently expose separate per-account or per-role numeric quota values, shared group quotas, or reserved disk capacity. If you lower the allowance below a user's existing usage, their files remain, but further uploads are blocked until enough space is freed or the limit is raised.

## Archive processing

Listing an archive and opening an entry read only the bytes they need from the stored file, with `Range` requests on S3, and use no temporary disk. A TAR.GZ or GZIP file has to be decompressed once from the start for its first listing, which takes CPU time and, on S3, downloads the whole object. Finished listings are kept in memory, up to about **128 MiB** per process, until nobody has opened the archive for 10 minutes.

Extraction and creation copy files to a private `flare-archive-*` directory under the operating system's temporary directory and remove it afterwards. Keep room there for the source, the expanded files, and the output. On S3, each file they store is one upload, which Flare doesn't read back. After a crash, stop every process that uses that directory before removing a leftover one.

[Supported sizes and formats](../guide/archives#supported-sizes-and-formats) lists the limits. They are fixed, and counted per process.

Archive reads honor a file's recorded storage target. Historical files without a recorded target use the active provider. Raw links, downloads and thumbnail requests that need the original read from the active provider, whatever target a file records. A preview can come from memory or from the database. Test the original download to check a migration. When a recorded target doesn't match the current S3 configuration, the request is refused; restore the matching settings or [migrate the storage](#changing-backend-or-bucket).

Set the same `NEXTAUTH_SECRET` on every replica, or visitors have to unlock protected archives again after a restart. Output files left behind by a failed operation are removed by the [storage deletion worker](./maintenance#account-storage-cleanup).

## Changing backend or bucket

::: warning A settings change does not move your files
While a different provider is selected but not yet saved, **Settings → Storage** says **Files already uploaded are not moved. Copy them to the new storage first, or they stop opening.** Its **How to move files** link opens this section.

Ordinary file reads use the active storage provider. Deletion follows the file's recorded storage target. When a file has no recorded target, deleting it individually or in a library selection uses the active provider if available. Whole-account cleanup leaves unknown targets for [operator review](./maintenance#resolve-an-unknown-storage-target). Switching from local to S3, between buckets, or back again requires migrating the bytes and reconciling their storage metadata.
:::

Plan a maintenance window:

1. Take a database backup and a complete file backup.
2. Pause account deletions and let [pending account-cleanup jobs](/hosting/maintenance#account-storage-cleanup) finish against the original backend. Confirm the queue is empty before switching its identity or removing the original uploads volume.
3. Pause uploads and stop application writes while copying data.
4. Copy every object, including avatars and favicon, preserving relative keys. Leave out `uploads/.exports/` (the S3 key prefix `.exports/`): finished data exports stay on the storage they were written to until they expire, and a copy would be one Flare never deletes. A database path such as `uploads/abc/image.png` maps to local `/app/uploads/abc/image.png` and S3 key `abc/image.png`.
5. Compare object counts, sizes, and representative checksums. Preserve appropriate content types and avatar access behavior. Copying bytes outside Flare does not update `File.storageTarget` or the account's `avatarStoragePath`/`avatarStorageTarget`. Record which verified copy is authoritative and [reconcile the affected metadata](#reconcile-copied-object-metadata) as part of the migration; otherwise later cleanup still follows the original target and can leave the new copy behind. Retain an inventory of old copies for separate retirement after verification.
6. Change the stored provider/bucket configuration and test before reopening access. Every app process, replicas included, uses the new settings from its next storage operation.
7. Keep the old files and backup until the migrated installation is verified.

Account-cleanup jobs preserve each object's recorded upload target, even when storage settings changed before the account was deleted. Older records with no reliable target remain unresolved for operator reconciliation. Local jobs continue against the local volume after a switch to S3. S3 jobs wait when the saved bucket, region, endpoint, or path-style setting differs from their recorded target; changing the active provider alone does not cancel them. Spaces around a saved value don't count as a difference: setup and **Settings → Storage** trim them, and files, avatars, and cleanup jobs recorded while a value had them still match. Restore matching settings during planned maintenance to resume pending work.

There is no built-in cross-provider migration wizard. Changing the backend, bucket, region or endpoint during a chunked upload ends that upload; ask users to start it again after maintenance. New access keys for the same bucket leave it running. See [backup and restore](/hosting/maintenance) for preserving the database/file relationship.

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

An avatar also has `User.avatarStoragePath` and `User.avatarStorageTarget`. Reconcile those only for the verified account and object. These fields do **not** rewrite its displayed `image` URL: an old S3 public URL can still point to the old bucket. Uploading the avatar again through Profile after migration publishes a fresh Flare URL and records its new target. Track any previous copies separately; each file or avatar records one authoritative target, not every backup or migration copy.
