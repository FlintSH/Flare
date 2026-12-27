---
title: Instance audit log
description: Investigate file activity, processing failures, account actions, role changes, and settings with searchable instance audit events.
---

# Investigate activity in the audit log

Choose **Admin → Audit log** or visit `/dashboard/audit`. You need `audit.read`, which Administrator includes. If it’s your only administration permission, **Audit log** appears directly in the dashboard bar. Each event shows the time, actor, action, outcome, target and available request or change details.

The header warns that the log includes private filenames and past account names. History starts when logging was installed. Deleting a file or account leaves its events in the log. The server operator can set a [retention period](#retention-and-operational-limits).

<Screenshot src="/screenshots/audit/audit-desktop.webp" alt="Flare Audit log on desktop showing investigation presets, search, filters, and compact recorded HTTP request events" caption="Choose Requests to focus on recorded HTTP activity, or another preset to investigate account and instance activity." />

**Activity unavailable** means the request failed. Choose **Refresh** to retry with the same filters. If you see **No activity matches these filters**, widen the time range or clear the filters.

The viewer resets its filters and displayed events when you switch accounts or sign in with a new browser session. When the tab detects sign-out or loss of `audit.read`, it clears the previous viewer; a refresh rejected for either reason also clears the loaded events. Sign in with an authorized account before reopening the log. These checks do not remove events from the instance’s history.

## Find an event

1. Open **Admin → Audit log**. The newest events appear first.
2. Start with an investigation preset, or search for an actor name, action, filename, target ID, or request ID. Presets apply immediately; **All activity** is the starting view and still includes request events.
3. Open **Filters** for **Category**, **Action**, and **Outcome**. Closing **Filters** keeps your edits. **Time range** defaults to **All time**, with **Last 24 hours**, **Last 7 days**, **Last 30 days**, and **Custom range** options. Custom **From** and **To** use your browser’s local time; event details also show **Timestamp (UTC)**.
4. With `users.read`, use **Person** to see what one account did: it starts at **Anyone**; search under **Find a person**, or choose **Filter by this account ID** when the search finds nobody, such as for a deleted account. <kbd>Enter</kbd> picks the highlighted person only once the results for what you typed have loaded. **Clear person** removes it. Expand **Filter by target or request ID** when you know an exact identifier; without `users.read` there is no **Person**, and **Filter by actor, target, or request ID** also has **Actor ID**. Choose **Apply filters**, then **Previous** / **Next** for older matches. Each page shows up to 50 events. **Refresh** reloads the currently applied filters.
5. Select an event row to expand **Details**, available request context, and **Actor ID**, **Target ID**, and **Request ID**. Select one of those IDs to apply its exact filter immediately; the other applied filters remain in place.
6. **Apply filters** appears when you edit a field. Press <kbd>Enter</kbd> in the search box to apply your edits, or choose **Clear filters** to discard them and return to all instance activity. The count on **Filters** and the summary above the events show which filters are in effect.

**View activity** in a user's **More actions** menu under [Users](./users) opens the log with **Person** set to that account.

### Link to a filtered view

The applied filters are kept in the page's address, so a filtered log can be bookmarked or sent to another reviewer with `audit.read`. Applying filters replaces the address rather than adding a browser history entry. The parameters are:

| Parameter                                                                | Value                                                                                                          |
| ------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------- |
| `q`, `category`, `action`, `outcome`, `actorId`, `targetId`, `requestId` | The same values as the filters, at most 200 characters each. `actorId` is the **Person** or **Actor ID**.      |
| `range`                                                                  | `1`, `7`, or `30` for the last 24 hours, 7 days, or 30 days, or `custom`. Left out, the range is **All time**. |
| `from`, `to`                                                             | With `range=custom` only: local date and time as `YYYY-MM-DDTHH:MM`, read in the viewer's own time zone.       |

For example, `/dashboard/audit?actorId=ACCOUNT_ID&range=7` shows what one account did in the last week. Opening such a link, or going **Back** to one, shows the filters in its address; **Audit log** in the dashboard bar opens the log with none. The applied filters, edits you haven't applied yet, the page you reached, and an expanded event stay put when the page updates for another reason, such as an upload finishing. A value the viewer doesn't recognize is left out, and the page opens on the rest. Because `from` and `to` are read in each viewer's time zone, send a UTC time range as a written note instead when reviewers are in different zones.

### Start an investigation

| Preset              | Applied criteria                                                                                                                                                         |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **All activity**    | Clears category, action, and outcome. Request events remain included.                                                                                                    |
| **Failed activity** | Outcome `failure`, across categories and actions. Denied requests are a separate outcome: select **Denied** under **Outcome** to investigate access refusals.            |
| **Sign-ins**        | Category `authentication` and action `auth.login`, with all outcomes. Includes the login attempts Flare recorded, not every operation performed by an identity provider. |
| **Account changes** | Category `accounts`, with all actions and outcomes in that category. Authentication, roles, and invitations have their own categories.                                   |
| **Requests**        | Category `requests`, with all actions and outcomes in that category. This isolates recorded HTTP request outcomes; it is not a complete infrastructure access log.       |

Choosing a preset applies your current search, time range, and exact actor/target/request IDs as well; it replaces only category, action, and outcome. The highlighted preset follows the applied criteria, rather than unapplied edits. **All activity** therefore keeps the rest of an investigation’s scope; **Clear filters** is the explicit way to clear everything. If a preset has no matches, widen or clear the retained scope. Existing audit events and retention rules are unchanged.

Request events use a compact row: method and path, actor, and local time share one line on a wider screen; actor and time wrap below the request on a phone. Select the row to inspect the full request, exact IDs, and recorded context. Successful events use a quieter presentation without a repeated success badge. **Failure** and **Denied** remain visible badges, and every expanded event names its **Outcome**. The Outcome filter still distinguishes all three results.

<Screenshot src="/screenshots/audit/audit-filtered.webp" alt="Audit log narrowed by filters to a smaller set of matching instance events" caption="Combine search, outcome, and time filters to focus an investigation." />

File snapshots in **Details** use the database file-size unit: `size` is in MiB (1,048,576 bytes), so a small text file can have a fractional value. Timestamps in expanded details are UTC; row times use your browser’s locale.

For [recorded database changes](#what-is-recorded), `after` snapshots use the values returned by that write, so a later concurrent edit is not substituted into the earlier actor’s event. `beforeObserved: true` marks a `before` snapshot gathered as pre-write context; it is not a guaranteed immediately preceding version when operations race. `changedFields` identifies submitted mutation fields, while differences between observed snapshots can also include concurrent changes. Deletion snapshots instead describe rows actually removed; a bulk deletion of listed records has an event for each row, while one that finds some of them gone already, or that deletes by a condition, such as the cleanup of old email and webhook deliveries, has one event with only the count. Snapshots hold selected fields, not a complete revision history.

A successful event describes the recorded application step. It is not proof that every later asynchronous step finished: an uploaded file can have a successful creation followed by a failed OCR or cleanup event. A denied request means Flare rejected that request; it does not prove the actor obtained the content. A request ID helps join work from one request; background work can have different context. Events inserted together can share a timestamp, and overlapping requests have no guaranteed total causal order. Use request/target IDs and the recorded changes rather than relying on row order alone.

<Screenshot src="/screenshots/audit/audit-details.webp" alt="Expanded audit event details showing recorded actor and target context with selected metadata" caption="Details retain useful operation context without exposing submitted passwords, token secrets, or file contents." />

## What is recorded

The log combines application mutations, selected file-access activity, authentication activity, failed requests, and background work. The exact event rows depend on the operation and what the application can safely identify.

| Area                        | Useful evidence                                                                                                                         |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Files and pastes            | Creation, updates, deletion, organization/sharing metadata, available filenames and IDs, and selected access requests.                  |
| Archives                    | Browsing, entry reads, extraction, creation, source filenames, and opened member paths where available.                                 |
| Folders, tags, and links    | Changes to organization, rules, shares, and shortened-link records.                                                                     |
| OCR and background work     | Processing outcomes and failures, file context where available, expiration and cleanup activity.                                        |
| Accounts and authentication | Sign-in/session events, account changes, credential-management actions, and failed or denied operations where attribution is available. |
| Roles and assignments       | Changed roles, permissions, membership, and the acting account.                                                                         |
| Invites                     | Invite creation, uses, revocation, account-deletion removal, and the accounts that joined, without invite tokens.                       |
| Instance configuration      | Settings, email, storage, and appearance changes with safe changed-field metadata.                                                      |
| Integrations                | Credential and webhook configuration/lifecycle activity without secret values.                                                          |

Flare records the changes it writes to these records as events named after the record and the database operation, such as `file.update`, `role.upsert`, or `file_tag.deleteMany`: files and pastes (`file`), folders (`folder`), tags (`tag`) and their file assignments (`file_tag`), accounts (`user`), roles (`role`), settings (`setting`), invites (`invite`), API tokens (`token`), upload profiles (`upload_profile`), webhooks (`webhook`) and their deliveries (`delivery`), queued email (`mail`), short links (`link`), and passkeys (`passkey`). A change that marks a webhook delivery or queued email failed, or records an error without cancelling it, has outcome **failure**. Sign-ins, sessions, storage cleanup, and file expiry record their own events instead. Other records, such as recovery codes, email links, and rate limits, have no change events.

When files are deleted in the library, or a folder or tag is deleted with its files, search for `file.delete` to see the individual files. Each removed folder has a `folder.delete` event. Use the request ID to see the events together. Removing the stored bytes follows as one `storage.deleted` event per file from **System**, which names the cleanup job instead of the file.

Some operations produce several events: a request result and individual changes made while handling it can both be relevant. Bulk and background operations may provide counts or IDs instead of a separate readable filename for every affected object. Anonymous or unresolvable activity cannot always name an account; background jobs can be attributed to the system. The audit viewer is not a complete HTTP access log or a replacement for application error logs.

A password or sign-in address change records one `user.update` event for the account, whether the person changes it, an administrator edits it, or a reset or confirmation link applies it. Changing an account's URL ID also records one `user.update` event, without one for each file whose address changes with it. Replacing an older password hash with Argon2id on the account's next sign-in keeps the same password, so it records nothing.

A person signing out their own sessions records `auth.session.revoked` for one session, with its ID as the target, or `auth.sessions.revoked` for several, in the `authentication` category with target type `session`. The details of `auth.sessions.revoked` give `count`, the number of sessions signed out, and `includesCurrent`: `false` for **Sign out everywhere else**, which keeps the person's own session, and `true` when every session ended.

View, download, and short-link click counters are not change events. Each counted request already has its own request event: a share-page visit is `file.view`, a raw or `/api/files/{path}` read is `file.read`, a download is `file.download` (including `/api/files/{path}?download=true`), and a short-link redirect is an `http.get` event whose target is the link, named by its short code. The totals remain on the file and link records. An update that changes another field together with a counter is still a change event, and its snapshots include the counter. Events from older versions keep the form they were written in: `file.update` and `link.update` for counters alone, short-link `http.get` without a target, and `?download=true` reads as `file.read`.

Direct S3 requests after a signed URL has been issued, CDN hits, external identity-provider activity, direct database/storage edits, and actions outside the Flare process are outside this audit boundary. File-access events show what the application served or authorized, not proof of a completed download or a person reading a file. A request status is recorded when the handler returns its response; streaming may still be in progress, and a later network disconnect may not produce a second audit event. Use your reverse proxy, provider, and database logs when an investigation crosses those boundaries.

Successful audit-list reads, successful thumbnail reads, and the reloads of **Profile → Integrations**, do not add a new event on every refresh. Failed or denied audit requests can appear as `audit.read`, and failed or denied thumbnail requests appear as `file.thumbnail`, so malformed filter checks and access refusals remain visible without the viewer filling itself with routine reads.

### Follow an OCR or storage failure

Search the filename or apply its **Target ID**, then review the event sequence. `ocr.started`, `ocr.completed`, and `ocr.failed` identify recognition work without storing extracted text. `ocr.completed` records the confidence, the length of the text, and the model that read it. If someone deletes an image while it waits in the queue, Flare skips it without recording an OCR event. If the image disappears during recognition, you may see `ocr.started` alone.

`file.view`, `file.read`, `file.download`, and `file.thumbnail` identify selected access paths; the recorded method/route distinguishes raw, direct, and media responses. `file.embed` is a link-preview fetcher, such as a chat app's, asking for a share link's [embed](/guide/embeds): it reads the card or is sent on to the file, and adds no view itself. A later `storage.delete_failed` means a byte-removal attempt failed; successful metadata deletion does not prove the object was erased. For **Unknown storage provenance**, the target ID identifies a cleanup job. The worker blocks that job without contacting storage. Follow the [storage cleanup guide](/hosting/maintenance#account-storage-cleanup) and application diagnostics before reconciling remaining objects.

Expiration records use `file.expiration.scheduled`, `file.expiration.cancelled`, and `file.expiration.applied`, retaining the file context and selected expiry metadata. Applied background work is attributed to the system. Scheduling success alone does not prove that the later action ran; inspect the applied event and current file state.

For [archive activity](/guide/archives), filter **Category** to `archives`. `archive.browse`, `archive.entry.read`, `archive.extract`, and `archive.create` record request outcomes. `archive.source.read` identifies source files staged for extraction or creation; browsing does not stage files. `archive.member.read` identifies a member whose preview or download starts at its first byte, with `details.size` and the bytes being sent in `details.bytes`; continuing ranges, such as seeking in a video, add only `archive.entry.read` request outcomes. Older `archive.member.read` events don't have `details.bytes`. `archive.member.extract` links a newly published file to its source archive and member path. Source/member read sizes are bytes, unlike file-snapshot sizes. A preview and a later download can produce separate reads. Entry contents and file passwords are excluded, and a successful response still does not prove complete delivery.

For [invite links](/admin/users#invite-links), filter **Category** to `invites`. `invite.create` records the note, creator, use limit, expiry, and granted role IDs. `invite.update` records a use or a revocation. `invite.redeem` records the account that joined, with its name and the role IDs it received; registration is anonymous, so its actor is not an existing account. `invite.delete` appears when deleting an account removes the invites it created. Invite tokens and their digests are never recorded.

For [AI agents](./agents#review-what-agents-did), filter **Category** to `mcp`, which is offered once an agent has made its first call. Connecting is recorded under `authentication`, as `agent_connection` and `oauth` events that the **Sign-ins** preset doesn't show. A busy agent adds many events; see [retention](#retention-and-operational-limits).

<Screenshot src="/screenshots/invites/audit-invites.webp" alt="Audit log filtered to the invites category showing invite update, redeem, and create events with their actors and invite notes" caption="Invite events trace who created each link and which account used it." />

<Screenshot src="/screenshots/audit/archive-events.webp" alt="Audit log filtered to archives showing real extraction and member events for Team handoff.zip alongside denied and failed archive requests" caption="Archive activity keeps source and output context alongside request outcomes. This capture comes from real operations on the disposable demonstration instance." />

## Access and privacy

`audit.read` exposes history across the whole instance, including actors and filenames associated with private or deleted content. It is separate from `content.read`, `users.read`, and `users.sessions`; reading the log does not grant file-content access or the ability to revoke another person's sessions. Ordinary accounts can inspect only their own [login history and active sessions](/guide/account#login-history-and-active-sessions).

Only Administrator has this access by default. A role manager with the necessary delegation authority can grant `audit.read` to a trusted reviewer. Removing the permission takes effect on the next authenticated request, including requests from an already open log page. There is no audit-log editing or deletion control, and neither named API tokens nor the legacy upload credential can read this API.

Authentication events can include a validated client IP and bounded user-agent string, when available. These are request metadata, not verified identities or locations; see [trusted proxy configuration](/hosting/reverse-proxy#client-addresses-in-session-history) for which forwarding headers supply the address.

The logger uses selected metadata, not a dump of request bodies or settings. Passwords, authorization/cookie values, API-token secrets, authenticator/recovery secrets, file contents, OCR text, and raw configuration secret values are not intended audit fields. Actor names, filenames, IDs, and operational metadata can still be sensitive. Restrict access to the database and backups as carefully as access to the viewer. Review event details before sharing a screenshot outside your instance.

## Retention and operational limits

Audit events start with this feature's installation; there is no backfill of earlier activity. They are stored in PostgreSQL and survive deletion of the actor account or target file. The viewer does not provide a purge or export button.

By default Flare keeps every audit event. The server operator can set **`FLARE_AUDIT_RETENTION_DAYS`** to a whole number of days, such as `365`, to delete older events automatically. It is an environment variable rather than a setting on purpose: someone who can change instance settings could otherwise shorten the log to remove evidence of their own actions. Only someone who controls the server's environment can change it, and the change takes effect when Flare restarts.

With the variable set, each Flare process checks about a minute after it starts and then every hour. It deletes events older than the cutoff, oldest first, in batches of 5,000 until none are left. Several processes can prune at the same time and share the work. Everything older than the cutoff is removed, including the per-file evidence recorded when an account was deleted. Each run that deletes events records one `audit.retention.applied` event in category `system`, attributed to **System**, whose details give `retentionDays`, the `cutoff` timestamp (UTC), the `count` of events removed, and `complete`. The details describe that run only: `complete: true` means it found nothing more to delete, apart from events another process was deleting at that moment. A run that stops on a database error still records the events it already removed, with `complete: false`, and the next hourly run continues. Filter **Category** to `system` to see when pruning ran.

Deleting events from the live table does not remove them from database backups made earlier. Keep backups for at least as long as you need to investigate past activity, and expire old backups under the same policy. Unset, empty, or `0` keeps every event. A value that is not a whole number from 1 to 36,500 is ignored with an error in the startup log, and every event is kept.

Most audit writes are best effort: a logging failure is reported in application diagnostics and does not stop the user's operation. Successful reads are recorded just after their response is sent, so a process that is killed can lose the last ones. An upload is recorded once its file is saved, together with the event for the new file, just before the answer; a process killed in that moment can lose both. A `503` that Flare sends because it is busy is not recorded; the application log has a warning for each. **Account deletion is an exception:** its per-file evidence is written in the same database transaction as the removal, so if that write fails, the whole deletion rolls back; resolve the database failure before retrying. An unavailable database, a killed process, or activity outside Flare can leave gaps. An empty search result does not prove that nothing happened.

These records are ordinary application database data. Operators with database access can modify them; there is no cryptographic tamper evidence, independent archival service, or guarantee of exhaustive security/compliance evidence. Include the database in [backups and restore checks](/hosting/maintenance#what-an-older-backup-brings-back), and retain infrastructure diagnostics appropriate to your own requirements. A database restore restores audit history only to that backup's point in time. Successful reads, share-page visits included, don't wait for PostgreSQL to write to disk, so a crash of PostgreSQL can also lose those of about the last second. While PostgreSQL is away or restarting, Flare keeps up to 2,500 of them in memory and writes them once it is back. Further ones are tried once each, and stopping Flare before PostgreSQL is back loses those in memory.

[Watch the recorded investigation](/demos#investigate-instance-activity).

## Troubleshoot missing or confusing activity

| Symptom                                           | Check                                                                                                                                                                                                                         |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Audit log is missing from the Admin menu          | Confirm your effective roles include `audit.read`; `users.read` alone is insufficient.                                                                                                                                        |
| A filename search returns no rows                 | Clear other filters, widen the time range, search the target ID, and check whether the activity predates installation. Some bulk events retain IDs/counts instead of names.                                                   |
| An actor or target no longer exists               | Recorded metadata survives deletion; use its ID and neighboring events rather than assuming the current account/file is still present.                                                                                        |
| A file was created but processing failed          | Inspect later OCR/background events and application diagnostics; upload acceptance and later processing have separate outcomes.                                                                                               |
| Expected events stop appearing                    | Check application logs and PostgreSQL health/storage, then reproduce one disposable operation. Do not infer success from missing events.                                                                                      |
| An operation appears more than once               | Compare action, request ID, and details; one request can cause multiple recorded changes.                                                                                                                                     |
| Many `GET /api/auth/[...nextauth]` request events | Each full page load in the app, sign-in pages included, reads the browser session once. Every other Flare tab open in that browser then reads it once to stay in step, and a tab reads it again when it comes back into view. |
| Views, downloads, or clicks have no change events | Counter increments are not change events. Filter by the file or link target and look for `file.view`, `file.read`, `file.download`, or the link's `http.get` request events instead.                                          |
