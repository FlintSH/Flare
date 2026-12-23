---
description: Create reusable permission groups, combine roles, delegate administration, and keep a safe recovery path.
---

# Roles and permissions

Roles let you give people the tools they need: a contributor can upload, a moderator can review content, and a designer can publish appearance without changing storage or account access. Choose **Admin → Roles** in the dashboard bar to manage them. You need **Manage roles** (`roles.manage`), or **Administrator**, to change roles.

Every account receives **Everyone**, the instance's shared starting permissions. Additional roles add permissions to that baseline. A person can have several roles, and there is no separate “normal user” or “admin user” account type.

<Screenshot src="/screenshots/roles/roles-overview.webp" alt="Roles screen with Admin, Moderator, and Everyone, an explanation of full administrator access, and collapsed permission groups" caption="Real demonstration instance: Everyone supplies the baseline; additional roles describe separate responsibilities." />

On a phone, choose a role at the top to edit it directly below the list. The reminder about combining permissions follows **Save role**. On a larger screen, it sits under the role list beside the editor.

## Your first roles

A new instance creates two roles automatically:

| Role         | Starting behavior                                                                                                                                                                            |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Everyone** | Applies automatically to every account, including future local and SSO accounts. Includes the existing personal file, organization, link, profile, integration, and appearance capabilities. |
| **Admin**    | Assigned to the first account. Its **Administrator** permission grants every permission, including newly added permissions, and bypasses role hierarchy.                                     |

Everyone does not initially grant invitations, account administration, content moderation, instance settings, role management, or quota bypass. Only administrators can create invite links until you grant [Create invites](./users#choose-who-can-invite). Administrators still follow maximum upload sizes, file validation, and applicable email verification rules.

Everyone cannot be deleted, renamed, reordered, manually assigned, or granted Administrator. You can change its permissions, color, and description. Removing a permission from Everyone affects every account that does not receive it through another role. Review that impact before saving: adding a restricted role does not subtract anything Everyone already grants.

## Create and assign a role

[Watch the recorded create-and-assign walkthrough](/demos#create-and-assign-a-role), then follow these steps on your own instance.

1. Choose **Admin → Roles**, then **New role**. Give it a clear name, such as **Content moderators**, a short description, and a distinguishable color. Until you save it, the role list shows the new role as **Not saved yet**.
2. Under **Permissions**, choose a group to expand its switches, or use **Find a permission…** to open all matching groups. Each group starts collapsed and shows how many of its permissions this role explicitly grants. Choose individual permissions for a narrowly scoped role; **Enable group** / **Clear group** changes the grantable switches in that group. While searching, these actions are named **Enable matches** / **Clear matches** and affect only the matching grantable permissions. <kbd>Enter</kbd> in the search field only searches; it never saves the role.
3. Set **Position** below the roles that should manage it. Higher positions mean higher authority for managing roles and accounts; position does not add feature permissions. Below Administrator, you can choose only positions under your own highest role. Another number shows the allowed range under the field and keeps **Create role** (**Save role** for a saved role) off until you correct it. Earlier versions locked the whole editor of a new role, including **Position** and **Save role**, once its number reached your highest role, so only discarding the role got you out.
4. Choose **Create role** in the bar at the end of the editor; for a role that is already saved, the button reads **Save role**. While the role has unsaved changes, that bar stays at the bottom of the screen as you scroll. Creating a role does not assign it to anyone.
5. Assign it under **Members**, beside the editor: choose **Add people**, search by **Name or email…**, and pick each person. Each change adds or removes only this role inside the server's role lock, saving at once without overwriting another administrator's concurrent role changes; **Remove** takes the role away again. Your own row has no **Remove**, so one click can't lock you out of this page. If a change fails, **Couldn’t add …** or **Couldn’t remove …** gives the reason, and the list shows who holds the role now. You can also open **Edit user → Roles** in **Users** and select the role there. Everyone is already included automatically.
6. Ask the person to refresh their workspace. Confirm that their intended workflow works and unrelated administrative actions are unavailable.

**Members** lists 25 people per page with a count beside the heading, and says **Create the role to add people.** for a role that isn't saved yet. Seeing who holds a role needs `users.read`; without it the panel says **You need “View users” to see members.** Adding and removing people goes through the same account update as **Edit user**, so it needs `users.roles` and the usual [delegation rules](#delegate-without-handing-over-the-instance): a role you can't grant says **You can only assign roles below your highest role, with permissions you have.**, and **Remove** is absent for a person you can't manage. Everyone has no members list, since it applies to every account.

Role pickers in **New user**, **Edit user**, and the invite form's **Roles for new accounts** end with **New role** for someone with `roles.manage`. It opens the role editor in a **New role** dialog, and the role made there with **Create role** is selected when the dialog closes.

Role names are 1–50 characters, descriptions up to 300 characters, and colors use six-digit hex values. An instance can have at most 100 roles, including Everyone and Admin. Several roles may have the same permissions. Use a small set of clear responsibilities before introducing many overlapping roles.

<Screenshot src="/screenshots/roles/role-editor.webp" alt="Moderator role editor filtered to the content moderation group, showing read, edit, and delete switches" caption="Search for a permission or group, review the grants, then save the role." />

<Screenshot src="/screenshots/roles/user-roles.webp" alt="Edit user dialog with both Moderator and Creator selected while Everyone applies automatically" caption="An account can combine several roles. Clearing one selection does not remove grants from its other roles." />

## How permissions combine

Permissions are **additive**. Flare combines Everyone and all assigned roles. If any role grants an action, the account can perform it. A disabled permission switch means that role does not grant it; it does not deny a permission granted elsewhere.

For example, removing **Upload files** from a **Readers** role will not stop uploads while Everyone still grants them. To make uploads opt-in, remove that permission from Everyone and grant it through a **Contributors** role. Existing files are not deleted when upload permission is removed. Without `files.share`, new uploads are forced private; removing that permission does not revoke existing public links.

The **Administrator** permission is a wildcard with full access. A role named “Administrator” without that permission is just another role; a differently named role containing it has full administrator access. Grant it only to people trusted with the entire instance.

<RoleLab />

## Permission reference

These are the keys used in role records and the session permission list. The interface groups them by the work they enable.

| Area                | Permission keys                                                                                              | What they allow                                                                                                                                                                                                                                                                                             |
| ------------------- | ------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Full administration | `administrator`                                                                                              | Every permission and hierarchy bypass; does not disable email policy or maximum file size.                                                                                                                                                                                                                  |
| Personal files      | `files.read`, `files.upload`, `files.update`, `files.delete`, `files.share`                                  | Browse owned files, upload, edit, delete, and change sharing. `files.share` also lets an account choose its own [embed](/guide/embeds) while the instance allows that; an embed it saved stops applying while it lacks the permission. These do not grant access to someone else's private files.           |
| Pastes              | `pastes.create`                                                                                              | Create a paste as a hosted text file. Upload access is also needed.                                                                                                                                                                                                                                         |
| Organization        | `folders.manage`, `folders.share`, `tags.manage`                                                             | Manage owned folders, publish/revoke folder links, and manage tags and rules.                                                                                                                                                                                                                               |
| Short links         | `links.read`, `links.create`, `links.delete`                                                                 | List, create, and delete owned short links separately. Changing where a link leads needs both `links.create` and `links.delete`, because it retires the old redirect; a role with one of them can't change destinations.                                                                                    |
| Profile and data    | `profile.update`, `profile.export`                                                                           | Change personal profile settings, including self-deletion, or export account data.                                                                                                                                                                                                                          |
| Saved uploads       | `uploadProfiles.manage`                                                                                      | Create, update, import, export, and choose upload profiles.                                                                                                                                                                                                                                                 |
| Integrations        | `tokens.manage`, `webhooks.manage`                                                                           | Manage one's own upload credentials and named tokens and [sign AI agents in](/admin/agents) to one's account, or webhook destinations and delivery controls, in the browser or through an agent with **Manage tokens and webhooks**. Tokens and agents never exceed the account's current role permissions. |
| Personal appearance | `appearance.personal`                                                                                        | Change personal appearance preferences.                                                                                                                                                                                                                                                                     |
| Invitations         | `invites.create`, `invites.manage`                                                                           | Create invite links and revoke your own, or view and revoke every account's invites. Neither reveals another person's link.                                                                                                                                                                                 |
| Accounts            | `users.read`, `users.create`, `users.update`, `users.delete`, `users.sessions`, `users.email`, `users.roles` | List, create, edit, delete accounts; invalidate sessions; manage email access; assign roles. These are independent permissions and obey hierarchy.                                                                                                                                                          |
| Content moderation  | `content.read`, `content.update`, `content.delete`                                                           | Inspect other accounts' files/links, change their file settings, or delete their content. Reading includes private and password-protected file access.                                                                                                                                                      |
| Role administration | `roles.manage`                                                                                               | Create and maintain roles within the delegation rules below.                                                                                                                                                                                                                                                |
| Audit history       | `audit.read`                                                                                                 | Read instance-wide audit events, including actors and private filenames. Does not grant content access or event deletion.                                                                                                                                                                                   |
| Instance settings   | `settings.read`, `settings.general`, `settings.security`, `settings.storage`, `settings.email`               | Inspect instance settings, change General, change registration, SSO, and the [MCP server](/admin/agents) switch, change storage/limits, or manage email configuration and delivery.                                                                                                                         |
| Instance appearance | `appearance.manage`                                                                                          | Manage the appearance studio, branding, assets, and favicon. The studio opens inside Settings, so pair it with `settings.read`. Executable custom CSS/head HTML requires Administrator.                                                                                                                     |
| Storage allowance   | `quotas.bypass`                                                                                              | Bypass the shared per-account storage quota, while retaining maximum file-size limits.                                                                                                                                                                                                                      |

Scheduling expiration needs `files.update` plus `files.delete` for deletion or `files.share` for making a file private. An expiring upload also requires the action permission, including inherited profile/account expiry. `profile.update` allows deleting your own account and its content even without `files.delete`, subject to administrator recovery protection. `profile.export`, `files.read`, and `links.read` are all required for the full account export, so removing reading permission cannot be bypassed by downloading an archive.

Your own verification, enrollment, recovery, and confirmed email-change flows remain available under their existing identity/email checks even without `profile.update`. They preserve a way to secure or recover the account and do not grant access to role administration.

[Archive tools](/guide/archives) reuse existing permissions. Owner-library browsing needs `files.read`; creation also needs `files.upload`, with `folders.manage` for a folder destination; extraction needs all three. Those library routes require source ownership, so `content.read` and Administrator do not grant extraction or creation from somebody else's files. Separate share-page browsing and entry downloads follow ordinary file access: eligible owners and `content.read` sessions retain privileged access, while other viewers follow public visibility and file-password checks. Share pages never offer extraction.

The file library shows each action only to roles with the permissions below; when an action changes something, the server checks the same permissions.

| Action in the library                                                                         | Needs                                                                                                                |
| --------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| **Copy link** (cards, sheets and image viewer), **Access** and **Password** in a file's sheet | `files.share`                                                                                                        |
| **Rename** in a file's sheet                                                                  | `files.update`                                                                                                       |
| **Expires → Change** in a file's sheet                                                        | `files.update`; scheduling also needs `files.delete` to delete or `files.share` to make private                      |
| **Delete file**                                                                               | `files.delete`                                                                                                       |
| **Browse archive**                                                                            | `files.read`                                                                                                         |
| Tags in a file's sheet, **Edit tags** for a selection                                         | `files.update` and `tags.manage`                                                                                     |
| **Apply rule to existing files…** in **Manage tags**                                          | `tags.manage` and `files.update`                                                                                     |
| **Move** in a file's sheet or for a selection                                                 | `files.update` and `folders.manage`                                                                                  |
| **Access and expiration** for a selection                                                     | `files.share` to change access or passwords, `files.update` with the expiry action's permission to change expiration |
| **Create archive**                                                                            | `files.read` and `files.upload`; `folders.manage` to save into a folder                                              |
| **Extract all**                                                                               | `files.read`, `files.upload`, and `folders.manage`                                                                   |
| **Upload here**                                                                               | `files.upload` and `folders.manage`                                                                                  |
| **New folder**, **Rename folder**, **Move to…**, **New subfolder**, **Remove folder**         | `folders.manage`                                                                                                     |
| **Share folder**                                                                              | `folders.share` and `folders.manage`                                                                                 |

**Select** appears when a role allows any action for a selection: **Create archive**, **Move**, **Edit tags**, **Access and expiration**, or **Delete**. Earlier versions showed **Upload here** to roles with `files.upload` but not `folders.manage`, and **Share folder** to roles with `folders.share` but not `folders.manage`; the upload, or creating or disabling the link, then failed. Both now appear only when the action can succeed.

Dashboard pages and Profile cards follow the same rule:

| Page or card                                                             | Needs                                                                                                             |
| ------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------- |
| **Files**                                                                | `files.read`                                                                                                      |
| **Upload**                                                               | `files.upload`                                                                                                    |
| **Paste**                                                                | `files.upload` and `pastes.create`                                                                                |
| **Links**                                                                | `links.read`                                                                                                      |
| **Admin → Users**                                                        | `users.read`; its **Invites** tab needs `invites.create` or `invites.manage`                                      |
| **Admin → Roles**                                                        | `roles.manage`                                                                                                    |
| **Admin → Audit log**                                                    | `audit.read`                                                                                                      |
| **Admin → Settings**                                                     | `settings.read`                                                                                                   |
| **Profile → Uploads**                                                    | `uploadProfiles.manage`, or `files.upload` and `profile.update`                                                   |
| **Profile → Integrations → Connections**                                 | `tokens.manage`                                                                                                   |
| Screenshot tools in **New connection**, and **Older setups**             | `files.upload` and `tokens.manage`                                                                                |
| **Profile → Integrations → Webhooks**                                    | `webhooks.manage`                                                                                                 |
| **Profile → Invites**                                                    | `invites.create` or `invites.manage`, without `users.read`; with `users.read` invites are under **Admin → Users** |
| **Profile → Your data → Export**                                         | `profile.export`, `files.read`, and `links.read`                                                                  |
| **AI agent** in **New connection**, and **Agent access** on an API token | `tokens.manage`, while the instance's MCP server is on                                                            |
| **Allow** on the **Connect an agent** screen an agent's sign-in opens    | `tokens.manage`, while the instance's MCP server is on                                                            |
| **Connect an agent** in **Admin → Settings → Access**                    | `settings.read` and `tokens.manage`, once the MCP server is saved on                                              |

Opening the address of a page without its permissions leads to **Profile**, which every account has, and a signed-out visitor to the sign-in page. Earlier versions sent people without `users.read` from **Users** to **Files** instead.

Permissions do not transfer file ownership, create per-folder membership lists, encrypt content from operators, or create separate storage pools. A role does not have its own numeric quota. Public URLs retain their sharing behavior: removing dashboard access does not revoke a previously shared public file, folder link, or short URL.

## Delegate without handing over the instance

A person with **Manage roles** can manage only roles **strictly below** their highest assigned role. The same hierarchy protects accounts: delegated account management cannot affect someone whose highest role is equal to or above the manager's. Equal positions are peers, even when the role names differ. The target account must also have no effective permission the manager lacks. This prevents a manager from acquiring a more capable account by resetting its credentials, even if its role has a lower position. Administrator bypasses these delegation checks.

Editing or deleting a role affects every account assigned that role, including accounts whose other roles have higher positions. That operation checks authority over the role itself; directly editing an account or its assignments checks the account’s complete authority.

A delegated manager cannot grant a permission they do not currently hold, including through editing an existing role, creating a role, or assigning a more powerful role. Editing or deleting an existing role also requires every permission it currently grants to be within the manager’s own grants, even for a rename or removal of a permission. **Manage roles** does not itself include **Assign roles** (`users.roles`), and **Edit users** does not allow changing role assignments. Give both role and account capabilities only where needed.

**Users** applies these same checks before it enables an account's actions and role choices. For the account, it compares effective permissions, as the server does: a stored permission key that this version of Flare doesn't recognize, such as one left behind by a downgrade, grants nothing and doesn't stop you from managing the account. A role's own stored keys still count when you assign, edit, or delete that role, so a delegated manager can't do any of those with a role that holds such a key.

Example responsibilities:

| Role                 | Useful grants beyond Everyone                                    | Intended scope                                                                            |
| -------------------- | ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Content moderators   | `users.read`, `content.read`, `content.update`, `content.delete` | Review accounts and moderate content without changing login details or settings.          |
| Appearance designers | `settings.read`, `appearance.manage`                             | Publish the instance's design without storage or email administration.                    |
| Account support      | `users.read`, `users.update`, `users.sessions`, `users.email`    | Help accounts below their role recover access; cannot assign roles without `users.roles`. |
| Contributors         | `files.upload`, `pastes.create`                                  | Restore upload/paste capabilities after those permissions are removed from Everyone.      |
| Community hosts      | `invites.create`                                                 | Invite people within the member limits while invites stay closed to everyone else.        |
| Invite reviewers     | `users.read`, `invites.manage`                                   | Review every invite and who joined in **Users → Invites**, and revoke misused links.      |

Custom CSS/head HTML requires Administrator because it can execute code in other people’s browser sessions; a delegated designer cannot use those advanced editors.

Turning on [administration through MCP](./agents#administration-through-mcp) also requires Administrator, though the MCP server switch beside it needs only `settings.security`: it lets agents act on users, roles, and settings for the people who connect them.

`audit.read` is a separate instance-wide permission. Administrator includes it; Everyone does not receive it by default. Delegating it exposes retained activity across all accounts, including filenames and actor identities for private content and accounts above the reader’s role. It does not confer `content.read`, `users.sessions`, or a way to edit/delete audit events. Review the [audit privacy and retention boundaries](./audit#access-and-privacy) before granting it.

Invitations are separate from account creation. `invites.create` lets a person bring in new accounts that receive Everyone, subject to the [member invite limits](./users#set-member-limits) unless they also have `users.create`. Attaching roles to an invite additionally requires `users.roles` and follows the delegation rules above, checked again when the link is used. `invites.manage` is instance-wide like content moderation, but it never reveals another person's invite link. The **Let everyone create invites** switch in Settings changes Everyone's `invites.create` grant; it requires `settings.security` and your own `invites.create`.

Content moderation is instance-wide and does not use the account-management hierarchy: these grants can apply to content owned by higher-ranked accounts. Content reading is sensitive: a moderator with `content.read` can see private content and bypass file passwords. Explain this access to the people using your instance. [Sharing and privacy](/guide/sharing) describes the reader-facing boundaries.

The group summaries count stored grants in this role, including unsaved edits, against the entire group even while search shows fewer switches. They do not add Everyone’s grants or another assigned role’s permissions. For a role containing **Administrator**, the summary reads **All N via Administrator** instead of showing explicit-grant counts: the wildcard gives full access regardless of individual switches. Searching temporarily opens matching groups; clear search to return to the groups you had opened. Selecting another role starts with its groups collapsed. No permission or assignment migration is needed for existing installations.

### Key permissions

Three permissions hold the keys to the instance: **Administrator** (`administrator`), **Security settings** (`settings.security`), which covers registration, single sign-on, and the MCP server switch, and **Email settings** (`settings.email`), which covers the SMTP connection that account mail, password resets included, goes out through. With any of them an account can decide who administers the instance, how people get in, or where their mail goes.

The delegation rules above already keep them a closed set: an account manages only accounts whose permissions it holds, and grants only permissions it holds. [AI agents](./agents#what-an-agent-can-never-do-whatever-it-was-granted) are held to a stricter rule. No agent can grant a key permission to anyone, whatever it was granted and whatever its account's role:

- It cannot give a user, or attach to an invite, a role that holds one, and cannot add one to any role, Everyone included. A role that already holds one keeps it, and an agent may still edit or remove that role within the usual rules.
- It cannot exempt an account that holds one from email verification.
- **While Everyone holds one**, every account and every new account holds it, so agents cannot create users or invites, open registration, or let everyone invite, and see no invite links at all. Everyone can never hold Administrator, but you can give it **Security settings** or **Email settings** here; doing so stops those agent actions until you take it off.

Agents can still give out roles with other powerful permissions, such as managing users or moderating content, where their account may. The [agent access](./agents#what-a-misled-agent-can-still-do) page explains what that means.

### Manage permissions on a phone

The same role groups and permission search are available on narrow screens. Open the navigation menu, choose **Roles** under **Admin**, then select a role or choose **New role**. The page scrolls down to the role's editor, below the role list. Expand a permission group or search for the permission, adjust its switches, then choose **Save role**, or **Create role** for a new one. Role hierarchy and validation are the same as on desktop.

<div style="max-width: 390px; margin-inline: auto">
<Screenshot src="/screenshots/roles/roles-mobile.webp" alt="Mobile role editor with separate View all content, Edit all content, and Delete all content switches" caption="Content reading, editing, and deletion remain separate choices on a phone." />
</div>

## Changes take effect on the next request

Saving a role changes only what you edited. An [API update](/api/roles#write-validation) that sends some fields, such as only a new color, keeps the role's other settings and permissions.

The server loads current permissions for authenticated requests. Removing a role or changing its permissions takes effect on the next request without waiting for a browser session to expire. A screen already open may still show old controls until refreshed; the server rejects actions that are no longer allowed. Once a signed-in browser sees the change, when it opens a page or the person comes back to the tab, it drops what it kept from other pages, so none of them shows what the old permissions allowed. Role, account, and email-policy changes saved at the same moment by different administrators apply one at a time, and each rechecks its author's current permissions when it runs.

[Named API tokens](/api/authentication#scopes-and-account-roles) must satisfy both their selected scope and their owner's current role permissions. The integrations screen offers a scope only while the owner's roles allow at least one of its operations, and hides scope chips the owner can no longer use. An existing upload token stops authorizing uploads when its owner's upload permission is removed. Changing a role does not erase tokens or their stored scope choices; granting the permission again can restore access to an otherwise valid token. Revoke the token too when you intend permanent retirement. An [AI agent](/admin/agents) follows the same rule on every tool call, whether it signed in or uses a token: the scopes of its connection and its owner's current role permissions must both allow the tool, so a role change reaches a connected agent on its next call. Flare checks that a token is neither revoked nor past its expiry on every request, and again when it publishes an upload, so a token revoked while an upload is in progress can't publish it (`403 Upload token has expired or been revoked.`).

The [continuous file library](/guide/library#scroll-through-your-library) and its date timeline use `files.read` for the signed-in account's own files. A named token can read that account's timeline only with both `files:read` scope and the owner's current `files.read` permission. Timeline counts and date ranges stay limited to owned files, including for administrators; reading another account's content uses the separate moderation workflow and permissions.

The tag editor's [current-membership read](/api/files#read-current-tags-for-a-selection) also requires `files.read` and stays limited to owned files. Its shared authentication helper accepts browser sessions and the legacy upload credential, but not named tokens. Applying tag changes still requires both `files.update` and `tags.manage`; reading assignments does not grant editing permission.

Removing `tokens.manage` stops credential management, including signing in or connecting new agents and editing or disconnecting existing ones, but existing tokens keep working while their scopes and the owner’s operation permissions allow them. That includes tokens agents already use and agents that already signed in. Revoke/rotate the credential, [revoke the account's sessions](./users#revoke-browser-sessions) to disconnect its signed-in agents, or remove those operation grants to stop its use. Saved profiles, preferences, and rules are not erased by removing their management permissions.

Existing scheduled expiration actions continue after role revocation. Removing `webhooks.manage` stops management access, but enabled webhook destinations and queued deliveries continue. Disable/delete the destination to retire it. Existing public links and already-issued S3 signed URLs have their own lifetimes. Permission changes cannot retract bytes already downloaded. Review [storage access](/hosting/storage#private-files-and-signed-links) when revoking sensitive content access.

## Protect a recovery account

Flare refuses role and account changes that would leave no **accessible administrator**. That means an account with the Administrator permission, durable access under the email policy, and a usable sign-in path: either a local password or a matching enabled OIDC identity with no local authenticator blocking SSO, and if **Require passkey to sign in** is on, at least one registered passkey or an account email with an unused passkey recovery code. A temporary all-user verification grace period alone is not a recovery path. The check verifies the configured issuer and enabled state; it cannot prove that the identity provider is online or its credentials work. Settings changes cannot disable the only administrator’s matching SSO provider; establish a local-password administrator first.

Before removing an administrator role, deleting an administrator account, or tightening email policy, establish and test another administrator's sign-in. Keep a local administrator login even if you use SSO. Verify its recovery address or maintain a deliberate policy exemption.

If an action is refused, assign a role granting Administrator to another trusted account, confirm its sign-in and email access, then retry. Removing Everyone permissions cannot remove Administrator's wildcard. These safeguards protect supported application operations; they cannot repair direct database edits, lost credentials, or a failed identity provider. Restore a known-good [backup](/hosting/maintenance) when no administrator can sign in, and use the [email lockout recovery](/admin/email#recover-from-an-email-lockout) procedure only when email enforcement is the cause.

## Upgrade an existing instance

The database migration replaces the former `USER`/`ADMIN` field with role assignments. Existing `ADMIN` accounts receive the Admin role. All accounts receive Everyone automatically, preserving the former personal capabilities without assigning an extra role to every user. Files, ownership, tokens, profiles, and SSO identities stay in place.

Existing dashboard clients must replace scalar `role` values with `roleIds` on create/update and `roles` in responses. The user-list filter becomes `roleId`. Legacy values are not a compatibility API. See the [session API contract](/api/roles) and [upgrade checklist](/hosting/maintenance#upgrading-to-roles).

## Troubleshoot access

| Symptom                                        | Check and recovery                                                                                                                           |
| ---------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| A permission seems impossible to remove        | Inspect Everyone and every assigned role. Another grant wins; there are no explicit denies.                                                  |
| A person can use an unexpected feature         | Check every role for that permission or Administrator, including the Everyone baseline.                                                      |
| A role or account is uneditable                | Your highest role must be strictly higher, the target account cannot have permissions you lack, and you need the specific action permission. |
| A former administrator has no settings access  | Confirm the migration completed and the account has a role containing `administrator`; inspect migration logs before changing data.          |
| A saved token stops working                    | Check its scope, the owner's current role grants, token revocation/expiry, and email access.                                                 |
| A user sees stale controls after a role change | Refresh the page. Authorization already uses current server permissions.                                                                     |
| Removing a role or account is refused          | Establish another accessible administrator before retrying.                                                                                  |

## Reproduce the permission checks locally

Contributors can run the real browser/API regression script against an isolated local instance. Start Flare on `http://127.0.0.1:3060` (or set `FLARE_ROLES_TEST_ORIGIN` to another loopback origin), complete setup with the demonstration name **Alex**, email `alex@example.test`, and password `Roles-demo-only-2026!`. Use a disposable database and local storage; the script creates accounts, roles, tokens, and files and temporarily changes Everyone and edits instance settings. These credentials are public fixtures, never production credentials.

From the repository root:

```sh
npm ci --prefix docs/site
cd docs/site
npx playwright install chromium
cd ../..
node scripts/roles/verify.cjs
```

Linux hosts also need Playwright's browser system libraries; a machine administrator can install those using `npx playwright install-deps chromium`. The script rejects non-loopback hostnames. `PW_CHROMIUM_EXECUTABLE_PATH` can select an existing Chromium binary.

The checks exercise first-account grants, additive roles, role and account hierarchy, self-escalation rejection, administrator recovery guards, delegated settings writes, credential redaction, live session/token revocation, and private uploads without sharing permission. Review its JSON results and exit status. It restores Everyone's starting grants on completion but deliberately leaves demonstration fixtures for inspection; discard the whole isolated instance afterward. The [session request walkthrough](/api/roles#run-a-request-against-a-disposable-instance) provides a smaller manual create/assign/remove example.

For the file-card and session-revocation UI checks, run this second script against the same disposable setup after the first script has finished:

```sh
node scripts/roles/verify-ui.cjs
```

It verifies that sharing-only roles can save a file password, editing-only roles can open expiration controls and cancel a schedule, and a real `204` session-revocation response closes the confirmation and signs out the target. It also injects a plain-text `403` and JSON `409` to test error rendering; those failure cases are simulations, clearly labeled in the result output. The script temporarily changes Everyone, restores its original grants, and removes its own fixture account and role. Run the scripts sequentially so their permission fixtures do not interfere.

Set `FLARE_ROLES_UI_SCREENSHOTS=docs/images/roles` only when intentionally refreshing the three documented UI regression screenshots from a production build. Review the captured images before committing them.

To check that the dashboard bar follows the same permissions, run `node scripts/navigation/verify-ui.cjs` against this instance afterward. [Navigation browser checks](/contributing#navigation-browser-checks) describes what it covers.

The separate [PostgreSQL regression recipe](/contributing#database-permission-and-avatar-regression-tests) verifies transaction, cleanup, and avatar-upload races. Set both `FLARE_ROLES_DATABASE_URL` and `FLARE_AVATAR_DATABASE_URL` to separate disposable databases; omitting either skips its suite. These are separate from the running browser-demo instance above.
