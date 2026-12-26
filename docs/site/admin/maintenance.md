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
- **Session-only**: Maintenance routes require a signed-in browser session and reject API tokens and MCP credentials. Every scan and action is recorded in the [Audit log](./audit) under the `settings` category; with `audit.read`, **Past maintenance in the audit log** at the bottom of the page opens those entries. An event's details give the results, such as `deleted`, `failed`, and `reclaimedBytes` for deleted orphans; events from version 3.2.2 and earlier lack most of them. One scan or storage cleanup runs at a time.

## Attention summary and system checks

When Maintenance opens, Flare runs lightweight checks that complete without walking your storage volume or bucket:

- **Status line and Needs attention**: Summarizes both attention items and system check warnings/errors. **Needs attention** appears only when something requires action (such as missing files, blocked storage deletions, quota drift, storage probe errors, runtime warnings, or findings from your last scan).
- **PostgreSQL**: Shows query latency, server version, database size, and the largest public tables.
- **Storage backend**: Reports the active target (local filesystem or S3 bucket/region), local disk free space when running on local storage, and a disk usage breakdown separating tracked files, account data exports, local ML models, temporary uploads, and **Orphans (last scan)**.
- **Storage write/read/delete probe**: Choose **Test storage** to write a 1 KB sentinel object under `uploads/.flare-health/`, read and verify its bytes, delete it, and report latency for each step.
- **Tools and runtime**: Checks `ffmpeg`, `sharp`, OCR and visual search model state, SMTP status, `NEXTAUTH_SECRET` and CORS warnings, `NEXTAUTH_URL` public origin, `FLARE_AUDIT_RETENTION_DAYS` (read-only; audit retention remains environment-managed), Bun runtime version, uptime, and memory usage.

## Storage integrity scan

Storage walks are always opt-in. Choose **Scan storage** to run a bounded dry-run inspection of the active storage backend (listing is bounded to 50,000 objects or 25 seconds per scan). File records are compared with that list 5,000 at a time, so the memory a scan needs doesn't grow with their number. Scan snapshots remain viewable until replaced, while destructive actions require a scan less than 1 hour old against the unchanged active storage target.

### What a scan checks

1. **Orphaned objects**: Objects in the active storage target older than the 24-hour safety window that are not referenced by any `File`, `User` avatar (versioned or legacy), active or legacy favicon, `DataExport`, pending `StorageDeletion` (including `writePending` avatar writes), or active chunked upload session. `uploads/.models/` and `uploads/.flare-health/` are always excluded. A scan counts every orphan per folder but lists only the 2,000 largest for review; delete those and scan again to reach the rest.
2. **Missing objects**: `File` rows explicitly pinned to the active storage target and uploaded before the scan started whose backing object was not found during a complete scan. Files pinned to a different storage backend (`otherTargetFileCount`) and historical files with no recorded storage target (`unknownTargetFileCount`) are reported separately and are never eligible for missing-record removal.
3. **Abandoned upload artifacts**: Expired chunk upload sessions in `tmp/uploads/` past the 24-hour inactivity limit, folders in `uploads/.parts/` that belong to no session and are older than 24 hours, Flare's own `.<uuid>.tmp` local assembly remnants under `uploads/` older than 24 hours (regular uploaded filenames ending in `.tmp` are treated as normal files/orphans), and Flare-owned incomplete S3 multipart uploads older than 24 hours (when the S3 endpoint supports `ListMultipartUploads`). If any `tmp/uploads/meta-*` session file is corrupted or unreadable, cleanup fails closed and skips local and S3 orphan multipart sweeps until an operator inspects and removes the broken metadata file once no active upload is using it.

**Account quota drift** is counted live, without a scan: accounts whose recorded `User.storageUsed` differs from the sum of their `File.size` rows by more than 0.01 MB or is negative.

### Safety guards

- **24-hour grace window**: Objects modified within the last 24 hours are skipped during orphan detection so uploads in progress are never flagged.
- **Live re-verification before deletion**: Deleting orphans never trusts a stale scan alone. Immediately before removing each selected object, Flare checks that the scan is still current (< 1 hour), complete, not flagged as suspected unmount, storage settings have not changed, the object is still unreferenced across every table and active upload session, its modification time is still older than the grace window, and (on local storage) it is a regular file rather than a symlink. Empty local UUID directories are pruned afterward.
- **Shared S3 bucket protection**: On S3, only recognized Flare key prefixes (known account `urlId/` prefixes, historical prefixes referenced by file, deletion, or upload records pinned to the active storage target, `avatars/`, `favicons/`, `favicon.png`, and `.exports/`) are listed for both object scans and incomplete multipart upload cleanup. Unrecognized top-level prefixes are reported read-only and never touched. Full S3 maintenance uses `ListBucket`, `ListBucketMultipartUploads`, `GetObject`, `PutObject`, `DeleteObject`, and `AbortMultipartUpload` on the configured bucket.
- **Database-restore guard**: If storage contains objects while PostgreSQL has no file records, none of the files tracked in PostgreSQL are found in the active storage target, orphaned bytes exceed 25% of referenced bytes, or more than half of all scanned orphans are newer than the latest uploaded file in PostgreSQL, Flare warns that the database may have been restored from an older backup and requires typing the exact deletion count before confirming.
- **Unmounted-volume guard**: If a complete scan finds zero objects while active-target files exist or more than half of active-target files appear missing, Flare blocks both orphan deletion and **Remove N records** until storage is verified. Missing-record removal also verifies each object live with a definitive missing-object response and rechecks the file's owner, path, and recorded target under the account row lock.
- **Truncated scans**: If listing hits its 50,000-object or 25-second ceiling, bulk orphan deletion and missing-file checks are disabled. The same applies when an S3 bucket stops answering partway through; if it never answers, the scan fails and the previous one stays.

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
