---
title: Roles and session contracts
description: Session-only role management, account role assignments, settings delegation, and migration compatibility for dashboard contributors.
---

# Roles and session contracts

Flare 3.0 replaces the scalar `role` account field used in 2.1 with role assignments. Existing custom dashboard clients must update their account writes, responses, and filtering as described below; the old field is no longer accepted. Named-token scopes remain unchanged, and tokens also follow their owner's current operation permissions.

The dashboard uses a **browser session** to administer roles and other accounts. These administration routes do not accept named API tokens or a legacy upload credential as a substitute for that session. An AI agent can do some of this work through the [MCP administration tools](./mcp#administration), where an administrator allows it; those call the same code, with the same hierarchy and further limits. The self-service profile route retains the separately documented legacy-credential compatibility path for ordinary preferences and deletion; [password/plain-email changes](./security#password-and-plain-email-changes) additionally require a browser session and security proof. They are listed here for contributors and existing dashboard clients; the [named-token OpenAPI document](/openapi.json) deliberately excludes them.

Authorization uses the current account's permissions from Everyone plus all assigned roles, reloaded for authenticated requests. The server rechecks authority inside serialized role/account mutations, so a stale open editor does not preserve permission after revocation. See the [roles guide](/admin/roles) for the permission catalog and safety rules.

## Role routes

| Method and path          | Permission                                            | Response                                        |
| ------------------------ | ----------------------------------------------------- | ----------------------------------------------- |
| `GET /api/roles`         | Any of `roles.manage`, `users.roles`, or `users.read` | `{ "roles": [...], "permissionGroups": [...] }` |
| `POST /api/roles`        | `roles.manage`, plus delegation checks                | `201` and the created role object               |
| `PATCH /api/roles/{id}`  | `roles.manage`, plus delegation checks                | `200` and the updated role object               |
| `DELETE /api/roles/{id}` | `roles.manage`, plus delegation checks                | `200` and `{ "success": true }`                 |

Administrator satisfies all permission checks. Role writes enforce same-origin requests. POST/PATCH require `Content-Type: application/json` and a body no larger than 32 KiB, including streamed bodies. GET responses use `Cache-Control: private, no-store`. Role IDs are opaque strings. The list is ordered by descending position, then name, and includes Everyone. Its `memberCount` counts every account for Everyone and explicit assignments for other roles.

A role has this shape; this example is demonstration data:

```json
{
  "id": "example_role_id",
  "name": "Content moderators",
  "description": "Review shared content and respond to reports.",
  "color": "#6366f1",
  "position": 20,
  "systemKey": null,
  "permissions": [
    "users.read",
    "content.read",
    "content.update",
    "content.delete"
  ],
  "maxUploadMb": null,
  "storageQuotaMb": 20480,
  "unlimitedStorage": false
}
```

`memberCount` is added by the list route. `permissionGroups` is an array of `{ id, label, description, permissions }`, where each permission is `{ key, label, description }`. Render the server catalog rather than inferring grants from the role's display name or color.

### Write validation

| Field              | Create default and rules                                                                               |
| ------------------ | ------------------------------------------------------------------------------------------------------ |
| `name`             | Required, trimmed, 1–50 characters.                                                                    |
| `description`      | Empty string by default; trimmed, at most 300 characters.                                              |
| `color`            | `#64748b` by default; exactly `#` plus six hex digits.                                                 |
| `position`         | `1` by default; integer from 1 through 1,000,000. Higher is above.                                     |
| `permissions`      | Empty array by default; unique keys from the permission catalog.                                       |
| `maxUploadMb`      | `null` by default; the largest file in MB, 1 to 1,073,741,824, or `null` to leave it to Everyone's.    |
| `storageQuotaMb`   | `null` by default; storage per account in MB, 1 to 1,073,741,824, or `null` to leave it to Everyone's. |
| `unlimitedStorage` | `false` by default; `true` lifts the storage limit and saves `storageQuotaMb` as `null`.               |

PATCH accepts a nonempty subset of these fields and leaves omitted fields unchanged; the defaults above apply only when creating a role. Unknown fields, duplicate permissions, unknown permission keys, and invalid values produce `400`. The maximum is **100 roles**, including built-in roles. Everyone's position is zero and cannot change; only it can use zero. Its name is fixed, it cannot be deleted, and it cannot receive `administrator`. Sending Everyone's current `name` or `position: 0` is accepted, because neither value changes.

The three limit fields are the role's [upload limits](/admin/roles#upload-limits). Only an administrator can change them; anyone else who sends different values gets `403` with `Only an administrator can change a role’s upload limits`, and sending the current values is accepted. Everyone's are always `null` and `false`: its limits are instance settings, and a change answers `403` with `Everyone’s limits are set in Settings, under Storage`. Roles saved before these fields existed read as `null`, `null`, `false`.

`systemKey` identifies the built-in roles and is server-owned. The initial Admin role can be renamed, recolored, reordered, edited, or deleted subject to the administrator recovery safeguard. Permission checks use its grants, not its system key or name.

### Delegation and errors

A non-administrator can change only roles below their own highest role and grant only permissions they currently hold. Both a role’s current and proposed position and full permission set are checked. A delegated manager cannot rename or delete a lower role that currently contains a permission the manager lacks, even when the proposed edit would remove that permission. Assigning/removing a role also checks the affected role's grants; removing an assignment is not an escape from the delegation boundary.

Errors use an `error` string; validation errors may additionally include `details`. A missing session returns `401`; insufficient permission/hierarchy returns `403`; an unknown role returns `404`. A mutation that would remove the last accessible administrator returns `409` and rolls back. Invalid Everyone changes and the total role limit return `400`; cross-origin writes return `403`, oversized JSON `413`, and an unsupported content type `415`.

The role rules answer with these `error` strings:

| Status | `error`                                                                             | When                                                                                         |
| ------ | ----------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `400`  | `Invalid role`                                                                      | The body breaks a field rule above; `details` lists what failed.                             |
| `400`  | `Everyone must keep its name and position and cannot grant Administrator`           | A new name or a position other than `0` for Everyone, or `administrator` in its permissions. |
| `400`  | `Only Everyone may use position zero`                                               | `position: 0` for any other role.                                                            |
| `400`  | `Everyone cannot be deleted`                                                        | `DELETE` for Everyone.                                                                       |
| `400`  | `This instance has reached the limit of 100 roles`                                  | Creating a role when 100 exist.                                                              |
| `403`  | `You can only manage roles below your highest role`                                 | The role is at or above your highest role, or holds `administrator`.                         |
| `403`  | `You can only grant permissions you already have`                                   | The role's current or proposed permissions include one you lack.                             |
| `403`  | `Only an administrator can change a role’s upload limits`                           | A non-administrator sent limit fields that differ from the role's.                           |
| `403`  | `Everyone’s limits are set in Settings, under Storage`                              | Limit fields that differ from Everyone's `null`, `null`, `false`.                            |
| `404`  | `Role not found`                                                                    | No role has that ID.                                                                         |
| `409`  | `Keep at least one administrator who can sign in and meets the email access policy` | The change would leave no accessible administrator.                                          |

A missing session answers `401` with `Authentication required`, and a session without `roles.manage` `403` with `Permission denied`. Each write then rechecks your account under a lock: losing `roles.manage` since the session was read answers `403` with `You no longer have permission for this action`, and an email policy that now requires you to verify your address answers `403` with `Your account no longer has access`.

Role edits/deletion apply to all members, including accounts with other, higher roles; authorization checks the edited role itself. Direct account writes and assignments instead check the target account’s full hierarchy and grants. Deleting a role removes its assignments. It does not delete accounts or files. Everyone and other roles continue granting their own permissions, so deleting one role is not a guarantee that all its former members lose each permission.

## Account contract changes

The former scalar `role: "USER" | "ADMIN"` no longer exists. Use:

- **Create:** `POST /api/users` with `name`, `email`, optional `password`, and optional `roleIds`. Empty/omitted roles uses Everyone alone; adding roles also requires `users.roles`.
- **Edit:** `PUT /api/users` with `id` and the fields being changed. A role-only edit can send `{ "id": "…", "roleIds": ["…"] }`. Role assignment needs `users.roles`; identity edits need `users.update`.
- **Read:** directory, account-creation, and account-update responses expose `roles`, an array of role summaries including implicit Everyone; session users also expose effective `permissions`. Read permission keys instead of comparing role names. The legacy `/api/users/{id}/login` metadata response contains only explicitly assigned roles and does not expose effective permissions.
- **Filter:** `GET /api/users?roleId=ROLE_ID` replaces the old scalar role filter. Filtering by Everyone returns all accounts. Pagination still uses `page` and `limit`, with an optional `search` value.
- **Invited accounts:** each `GET /api/users` item includes `invitedBy`, either `null` or `{ "id": "…", "name": "…" }` for the account that created the [invite](./invites) it joined with. It becomes `null` when that creator's account is deleted. Create and update responses omit the field.

`roleIds` is a replacement set of at most 100 distinct, existing, non-Everyone role IDs. Omitting it on update preserves assignments; passing `[]` removes additional roles. Never send Everyone's ID: it applies implicitly. The old `role` field is no longer supported; update custom dashboard clients with the server migration.

A non-administrator also cannot manage an account whose effective permissions include grants the actor lacks, even when its role position is lower. This prevents credential-reset escalation. Account actions obey the [individual permission matrix](/admin/users#roles-and-permissions), target-account hierarchy, and last-accessible-administrator protection. A successful role-only update does not grant identity-edit authority. Assignments change server authorization on the next request, even if a browser's old session display has not refreshed.

An administrator email/password change revokes the target's existing browser sessions even when account email features are disabled. It preserves authenticator enrollment, registered passkeys, both recovery-code sets, and `passkeyRequired`. User administration cannot turn off that requirement; its owner must use the [security session controls](./security) with fresh passkey or dedicated recovery proof.

File links look an account up by URL ID first and by vanity ID second, so `PUT /api/users` and `PUT /api/profile` treat both as one set of names. A new `urlId` or `vanityId` that another account uses as either kind of ID answers `400` with one of `URL ID is already in use`, `This URL ID conflicts with an existing vanity URL`, `This vanity URL is already taken`, or `This vanity URL conflicts with an existing URL ID`; so does making an account's URL ID and vanity ID the same. Earlier builds checked new vanity IDs only, so a changed URL ID could take over another account's vanity links. A `urlId` that is one of the reserved application paths, `admin` or `setup` in any letter case, answers `400` with `This URL path is reserved and cannot be used`, as a reserved `vanityId` does; earlier builds saved it. With account email disabled, `PUT /api/users` refuses an address another account uses as written with `400` and `Email already exists`, where earlier builds answered `500`. Each edit checks these in the transaction that saves it.

## Run a request against a disposable instance

This example runs in the developer console of an **already signed-in, disposable local Flare instance**. It creates a real role and then assigns it to an existing demonstration account. Replace the account ID with the real ID from that local instance. Do not run it on the documentation site or paste credentials into it. Your session needs Administrator, or `roles.manage`, `users.roles`, `users.read`, and `content.read` together and must pass the hierarchy and delegation checks. The latter two grants are needed because the example gives them to the role.

```js
async function request(path, method = 'GET', body) {
  const response = await fetch(path, {
    method,
    credentials: 'same-origin',
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  })
  const result = await response.json()
  if (!response.ok) throw new Error(`${response.status}: ${result.error}`)
  return result
}

const role = await request('/api/roles', 'POST', {
  name: 'Demo reviewers',
  description: 'Disposable permission walkthrough.',
  color: '#6366f1',
  position: 20,
  permissions: ['users.read', 'content.read'],
})
console.log(role.id)

const targetUserId = 'REPLACE_WITH_DISPOSABLE_ACCOUNT_ID'
await request('/api/users', 'PUT', {
  id: targetUserId,
  roleIds: [role.id],
})
```

The assignment replaces that account's additional roles, so use an account created for this demonstration. Sign in as that account in another browser context and verify that content reading works while content changes, deletion, role editing, and instance settings remain denied. Clean up with the original privileged session:

```js
await request(`/api/roles/${encodeURIComponent(role.id)}`, 'DELETE')
```

Removing the demo role removes its assignments, leaving the account's Everyone permissions. This is a session example, not a token recipe. The [API request builder](/api/#explore-a-request) continues to offer only supported named-token operations.

## Revoke browser sessions

`DELETE /api/users/{id}/sessions` requires a browser session with `users.sessions` and the target-account delegation checks. Success is **204 No Content**. Check the HTTP status without calling `response.json()` on that empty body. The dashboard closes the confirmation and shows **Sessions revoked**; the target must authenticate again on a subsequent protected request.

From the developer console of the disposable instance above, use a session with `users.sessions` and an isolated target account:

```js
const revocation = await fetch(
  `/api/users/${encodeURIComponent(targetUserId)}/sessions`,
  { method: 'DELETE', credentials: 'same-origin' }
)
if (!revocation.ok) throw new Error(`Revocation failed: ${revocation.status}`)
console.log('Sessions revoked')
```

The owner can also revoke one or all of their own sessions through the separate [profile session API](./activity), which returns JSON rather than this administrator endpoint’s `204`.

Revoking browser sessions does not revoke named API tokens or rotate the legacy upload credential. Those remain usable according to their scopes and the account's current permissions until separately revoked, expired, or rotated.

## Avatar publication and removal

`POST /api/profile/avatar` requires a browser session with `profile.update` and a same-origin `multipart/form-data` request whose `file` is a PNG, JPEG, GIF, or WebP image of at most 2 MB. Success remains `200` with `{ "success": true, "url": "…" }`. Use that returned URL: new avatars have a unique key per upload, not a predictable account-ID filename. This route is the only way to set an avatar: `PUT /api/profile` ignores an `image` field, which earlier versions saved as given, without any of these checks.

Nothing is stored for a rejected request. A request from another origin returns `403`, another content type `415`, and a body over 2 MB plus 64 KB of form framing `413`, without the body being read in full. The form then needs a `file` (`400`) of at most 2 MB (`413`) declared as one of the four types (`415`) whose content really is that format (`400`). Earlier versions checked neither the origin nor the size, accepted any declared `image/*` type, and accepted content whose format they couldn't detect.

An accepted image gets a durable write intent before storage I/O; the server then rechecks the account, current permission, and quota before publishing it. A failed publication leaves the previous avatar in place and retains cleanup work for the new bytes. Missing authentication returns `401`; lost permission `403`; a deleted account `404`; a cancelled write intent `409`; an exceeded quota `413`; and a storage failure `500`.

`DELETE /api/users/{id}/avatar` requires a same-origin browser session with `users.update` and target-account delegation authority. It clears the image and stored avatar metadata while queuing the old owned object's cleanup in the same transaction. Success is `204 No Content`; byte removal happens later through the worker.

`GET /api/avatars/{filename}` remains public but serves only a currently referenced avatar. An obsolete or unowned key returns `404`. New stored avatars use their recorded target; missing or mismatched target configuration returns `503` rather than reading the same key from another backend. Legacy avatars without provenance retain their previous read behavior. Cached images and direct S3 public URLs can outlive a metadata change until cache expiry or object cleanup.

The [operator recovery guide](/hosting/maintenance#recover-an-interrupted-avatar-write) covers retained write intents after a process crash. These changes add no named-token scope or webhook event.

## Account deletion

`DELETE /api/users/{id}` requires a browser session with `users.delete`, a same-origin request, and the target-account delegation checks. `DELETE /api/profile` deletes the caller's own account with `profile.update`; it uses the [shared session/legacy-credential authentication rules](/api/endpoint-inventory#dashboard-routes-using-the-shared-account-helper) and is not available to named API tokens. Neither operation requires a separate session-revocation or file-deletion grant.

Both return **204 No Content** after per-file deletion audit records, account removal, database cascades, and durable storage-cleanup jobs commit in one transaction. The audit records are one `file.delete` event per file and one `invite.delete` event per invite link the account created, with `details.reason` `Account deleted`. Like every event recorded while handling a request, they carry its `requestId`, `method`, and `route`; earlier builds left `method` and `route` null on them. The audit insert is part of this transaction; if it fails, account deletion and queued cleanup roll back together. File jobs are queued in bulk, with a 120-second transaction budget for account deletion. Do not parse the successful body as JSON. Authorization or last-accessible-administrator rejection rolls back the deletion and queued work; stored objects are never deleted before that commit. Deleted accounts and their credentials then fail subsequent authentication.

The response does not promise that object bytes have already been erased. An application worker deletes recorded files and app-owned avatars asynchronously against their recorded storage targets, preserving failed jobs for retry. Historical files without reliable storage provenance create unknown-target jobs that retain their paths for operator reconciliation; they do not authorize deletion against the current backend. Already-issued object-storage links can remain usable until cleanup or link expiry. The [operator cleanup guide](/hosting/maintenance#account-storage-cleanup) covers retries, backend identity changes, and recovery. The same durable queue also handles avatar cleanup; individual file and moderation deletion behavior is unchanged.

## Content moderation deletion

`DELETE /api/users/{id}/urls/{urlId}` requires an interactive session with `content.delete` and a same-origin request. It deletes only a short link whose owner matches the target account in the path; a missing link or wrong owner returns `404`. Success is `204 No Content`; do not parse a successful response body as JSON. This is separate from the named-token `DELETE /api/urls/{id}`, which remains limited to the token owner's links. Public redirects stop after deletion.

## Delegated settings writes

`GET /api/settings` returns private settings only for an interactive session with `settings.read`; named tokens receive the public projection. Storage and OIDC secrets are masked in that response as empty strings. When you write settings back, an empty `general.oidc.clientSecret`, `general.storage.s3.accessKeyId`, or `general.storage.s3.secretAccessKey` keeps the saved value, in `PATCH` and in the legacy `POST` alike, so a client can return what it read without erasing credentials.

For `PATCH /api/settings`, send a partial `{ "settings": { ... } }` body. Every supplied section is checked before any changes are accepted:

| Field                                                                                | Permission          |
| ------------------------------------------------------------------------------------ | ------------------- |
| `settings.general.credits`, `settings.general.ocr`                                   | `settings.general`  |
| `settings.general.registrations` (including `inviteLimits`), `settings.general.oidc` | `settings.security` |
| `settings.general.storage`                                                           | `settings.storage`  |
| `settings.appearance`                                                                | `appearance.manage` |
| `settings.advanced` (custom CSS/head HTML)                                           | `administrator`     |

Whether Everyone can create invites is stored on the Everyone role, not in settings. Change it with `PUT /api/settings/invites`, which needs `settings.security` and the caller's own `invites.create`; see [invite contracts](./invites#change-who-can-invite).

Empty/unknown sections do not grant an escape from these checks. Custom CSS/head HTML can execute code in the instance browser context and therefore requires Administrator. `settings.appearance` accepts only `dark`, `light`, or `system` for `theme` and HSL or hex values for `customColors`, because both are written into every page; other values return `400` with a message such as `Classic colors must be HSL values such as 222.2 84% 4.9% or hex colors such as #1e293b.` See [saved appearance fields](/hosting/configuration#saved-appearance-fields). The legacy whole-settings `POST /api/settings` operation also requires Administrator. Email and the appearance studio retain their dedicated routes. Reading settings does not grant permission to write any section; writing a section does not authorize replacing the whole configuration.

## Tokens, events, and compatibility

Named-token scope names and their supported paths are unchanged. They now intersect the owner's current permissions: for example `files:upload` also needs `files.upload`; creating a link with `urls:write` needs `links.create`, and deleting one needs `links.delete`. See [authentication](/api/authentication#scopes-and-account-roles).

Role edits, account assignments, and invite changes do not emit a webhook event. The existing `file.ready` payload, version, signing format, retry policy, and event JSON Schema are unchanged. Webhook management itself requires `webhooks.manage`; it is not a named-token capability.
