---
description: Check instance health, scan storage for orphaned or missing objects, inspect background queues, clear caches, and export redacted diagnostics from Settings → Maintenance.
---

# Maintenance and instance health

Open **Admin → Settings → Maintenance** (`/dashboard/settings?section=maintenance`) to check whether your Flare instance is healthy and run safe storage, queue, and cache repairs without connecting to the server shell.

Maintenance operations run immediately on the saved instance configuration and do not use the Settings save bar. If **Settings → Storage** has unsaved edits, save or discard them before running storage scans or storage repairs.

<Screenshot src="/screenshots/maintenance/settings-maintenance-desktop.webp" alt="Settings → Maintenance on desktop showing Needs attention, Storage integrity with disk usage breakdown, Background queues & workers, System checks & runtime, and Database & cache hygiene." caption="Settings → Maintenance brings live health checks, dry-run storage integrity scans, queue controls, and cache hygiene into one screen (demonstration fixture data)." />

## Permissions and privacy

- **View health and aggregates (`settings.read`)**: Read system checks, queue counts, disk usage breakdown, database table sizes, cache counts, and redacted diagnostic downloads. Without `content.read`, file names, storage paths, orphan prefixes, temporary artifact labels, raw blocked-job errors, and unrecognized S3 prefixes are omitted or replaced with generic labels. Without `users.read`, account names and email addresses are redacted. Non-administrators also receive a generic message on failed storage probes.
- **Run scans and maintenance actions (`administrator`)**: Run storage integrity scans, probe storage read/write access, delete orphaned objects after re-verification, remove missing-file records, recalculate account quotas, retry failed background jobs, dismiss blocked storage deletion jobs, clear video thumbnails, and remove unused local ML models.
- **Session-only** maintenance routes require a signed-in browser session and reject API tokens and MCP credentials. Flare records scans and actions in the [Audit log](./audit) under `settings`. With `audit.read`, **Past maintenance in the audit log** at the bottom of the page opens those entries. Event details include results such as `deleted`, `failed` and `reclaimedBytes` for deleted orphans. Events from version 3.2.2 and earlier lack most of these details.

## Attention summary and system checks

When Maintenance opens, Flare runs lightweight checks that complete without walking your storage volume or bucket:

- **Status line and Needs attention**: Summarizes both attention items and system check warnings/errors. **Needs attention** appears only when something requires action (such as missing files, blocked storage deletions, quota drift, storage probe errors, runtime warnings, or findings from your last scan).
- **PostgreSQL**: Shows query latency, server version, database size, and the largest public tables.
- **Storage backend**: Reports the active target (local filesystem or S3 bucket/region), local disk free space when running on local storage, and a disk usage breakdown separating tracked files, account data exports, local ML models, temporary uploads, and **Orphans (last scan)**.
- **Storage write/read/delete probe**: Choose **Test storage** to write a 1 KB sentinel object under `uploads/.flare-health/`, read and verify its bytes, delete it, and report latency for each step.
- **Tools and runtime**: Checks `ffmpeg`, `sharp`, OCR and visual search model state, SMTP status, `NEXTAUTH_SECRET` and CORS warnings, `NEXTAUTH_URL` public origin, `FLARE_AUDIT_RETENTION_DAYS` (read-only; audit retention remains environment-managed), Bun runtime version, uptime, and memory usage.

## Storage integrity scan

Choose **Scan storage** to inspect the active storage target without changing it. Flare lists up to 50,000 objects or stops listing after 25 seconds, then compares file records with the list 5,000 at a time. Results stay visible until the next scan replaces them.

Each Flare process runs only one scan or storage cleanup at a time. Other replicas can run their own, so coordinate scans and cleanups across replicas.

### What a scan checks

1. **Orphaned objects**: Objects in the active storage target older than the 24-hour safety window that are not referenced by any `File`, `User` avatar (versioned or legacy), active or legacy favicon, `DataExport`, pending `StorageDeletion` (including `writePending` avatar writes), or active chunked upload session. `uploads/.models/` and `uploads/.flare-health/` are always excluded. A scan counts every orphan per folder but lists only the 2,000 largest for review; delete those and scan again to reach the rest.
2. **Missing objects**: `File` rows explicitly pinned to the active storage target and uploaded before the scan started whose backing object was not found during a complete scan. Files pinned to a different storage backend (`otherTargetFileCount`) and historical files with no recorded storage target (`unknownTargetFileCount`) are reported separately and are never eligible for missing-record removal.
3. **Abandoned upload artifacts**: Expired chunk upload sessions in `tmp/uploads/` past the 24-hour inactivity limit, folders in `uploads/.parts/` that belong to no session and are older than 24 hours, Flare's own `.<uuid>.tmp` local assembly remnants under `uploads/` older than 24 hours (regular uploaded filenames ending in `.tmp` are treated as normal files/orphans), and Flare-owned incomplete S3 multipart uploads older than 24 hours (when the S3 endpoint supports `ListMultipartUploads`). If any `tmp/uploads/meta-*` session file is corrupted or unreadable, cleanup fails closed and skips local and S3 orphan multipart sweeps until an operator inspects and removes the broken metadata file once no active upload is using it.

**Account quota drift** is counted live, without a scan: accounts whose recorded `User.storageUsed` differs from the sum of their `File.size` rows by more than 0.01 MB or is negative.

### Safety guards

- **Before each batch** of up to 500 orphan deletions or missing-record removals, Flare checks that the selected scan is still the latest, finished within the past hour, covered the active storage target, completed its listing and raised no unmount warning.
- **Before deleting each orphan**, Flare checks database and upload session references again and skips objects modified in the past 24 hours. On local storage it deletes only regular files, skips symlinks and prunes empty upload directories afterward.
- **Before removing each missing record**, Flare confirms the object is still missing, then rechecks the owner, path and recorded target under the account row lock.
- **Clean up** checks for expired upload sessions and abandoned local or S3 multipart uploads independently of the scan. Only leftover `.<uuid>.tmp` files require a current, complete scan of the active target with no unmount warning. The dashboard disables **Clean up** if the target has changed or Flare suspects an unmounted volume.
- **Shared S3 bucket protection**: On S3, only recognized Flare key prefixes (known account `urlId/` prefixes, historical prefixes referenced by file, deletion, or upload records pinned to the active storage target, `avatars/`, `favicons/`, `favicon.png`, and `.exports/`) are listed for both object scans and incomplete multipart upload cleanup. Unrecognized top-level prefixes are reported read-only and never touched. Full S3 maintenance uses `ListBucket`, `ListBucketMultipartUploads`, `GetObject`, `PutObject`, `DeleteObject`, and `AbortMultipartUpload` on the configured bucket.
- **Truncated scans**: If listing hits its 50,000-object or 25-second ceiling, bulk orphan deletion and missing-file checks are disabled. The same applies when an S3 bucket stops answering partway through; if it never answers, the scan fails and the previous one stays.

Flare infers possible database restores and unmounted volumes from the scan results. These warnings can miss a problem or have another cause. Check the mount or bucket and your database backup before deleting anything, even if neither warning appears.

- **Possible database restore** appears when the scan finds orphans but no objects that match file records in PostgreSQL, including when there are no file records. Flare also warns if orphaned bytes exceed 25% of a nonzero referenced total, or more than half the orphans are newer than the latest file upload in PostgreSQL. When warned, type the number of selected orphans to confirm deletion.
- **Storage may be unmounted or pointing to the wrong bucket.** A complete scan triggers this warning if it finds no objects despite file records for the active target, or if more than half of that target's files appear missing. Flare blocks orphan deletion and **Remove N records**. Check the storage target and run a fresh scan.

## Background queues & workers

The **Background queues & workers** ledger shows **Waiting**, **Failed**, and **Blocked** counts alongside worker status for:

- **Storage cleanup** (`StorageDeletion`)
- **File expiration** (`Event`)
- **Email outbox** (`MailOutbox`)
- **Webhook deliveries** (`WebhookDelivery`)
- **Account exports** (`DataExport`)
- **Search & OCR indexing** (summary row linking to [Settings → General → Search](/admin/#index-existing-files))

Workers check their queues by themselves. Administrators can **Retry failed** jobs on eligible queues:

- **Storage cleanup**: Retries only previously failed (`attempts > 0` with an error) jobs whose recorded target is reachable; never advances intentional never-attempted delays (such as the ZIP of a cancelled export a worker may still be writing).
- **File expiration**: Resets failed expiration events to `PENDING` while preserving their original `scheduledAt` timestamp so the expiry worker still applies them.
- **Email outbox**: Retries failed non-test outbox entries when outgoing email and the link feature are enabled and any associated email token still exists, matches the recipient/account/purpose, and has not expired or been consumed.
- **Webhook deliveries**: Retries recent (last 7 days), past-cooldown failed deliveries for enabled webhooks across accounts, excluding permanent 3xx and 4xx rejections (except `408` and `429`) and honoring each account and webhook's pending queue capacity under the webhook queue lock (preserving event IDs so receivers can deduplicate).

When **Storage cleanup** has blocked jobs (jobs marked `blocked` by the worker, jobs with unknown provenance, jobs pinned to an unreachable S3 target, or stale avatar write intents older than 1 hour), expand **Blocked storage deletions**:

- **Stale avatar write intents**: Shown read-only for inspection. Because releasing a write intent while an upload writer is still active can delete a newly saved avatar, stop writers first and follow the operator recovery steps in [Backups, upgrades, and maintenance](/hosting/maintenance).
- **Unknown provenance or unreachable S3 target**: Dismissing removes the record from the queue without deleting any stored bytes. Restore matching S3 settings or remove the object manually in storage if you want the bytes gone; see [Backups, upgrades, and maintenance](/hosting/maintenance).

## Database & cache hygiene {#database-and-cache-hygiene}

- **Video thumbnails**: Shows cached `VideoFrame` rows, database bytes used, and failed or stale markers. Choose **Retry failed videos** to clear only failed (`image IS NULL`) and stale-path rows immediately after installing `ffmpeg`, or **Clear all thumbnails** to reclaim PostgreSQL space (thumbnails regenerate on demand).
- **Visual search index**: Shows `FileVisualIndex` row count, database footprint, and any rows generated by an older model (with a link to **Index existing files**).
- **Unused local ML models**: Appears only when OCR or visual search is disabled in saved settings and a downloaded model remains under `uploads/.models/` (never shown for custom environment-provided model directories).

## Redacted diagnostic bundle

Open **Diagnostics → Download JSON** or **Diagnostics → Copy diagnostics** to export an allowlisted JSON snapshot containing Flare version, runtime stats, feature flags, system check outcomes, database table sizes, disk usage breakdown, queue counts, hygiene counts, and aggregate scan totals.

Diagnostic exports never include secrets, database URLs, S3 credentials, bucket names, private origins, SMTP credentials, user email addresses, or file paths.
