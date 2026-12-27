---
title: Agent access (MCP server)
description: Turn Flare's MCP server on or off, decide who can connect AI agents, and review what agents did.
---

# Agent access (MCP server)

The MCP server lets people connect AI agents such as Claude Code, Codex, Cursor, Claude, and ChatGPT to their own Flare accounts, by signing in through the browser or with a token. It is off on every instance, new or upgraded, until someone with `settings.security` turns it on in **Admin → Settings → Access**. While it's off, [search](../guide/moving-around#search-everything) lists **AI agents** for those administrators marked **Off**, leading to this switch; other people don't see it.

## Turn it on

1. Choose **Admin → Settings**, then the **Access** section, and find the **MCP server** card below **Single sign-on (OIDC)**.
2. Turn on **Enable the MCP server**.
3. Choose **Save settings**. **Settings saved** confirms it.

<Screenshot src="/screenshots/agents/settings-mcp-server.webp" alt="MCP server enabled in Access, with the administration switch and Server URL below it" caption="Enabling the server reveals the separate administration switch and the address to copy for local clients." />

To connect an agent, the account owner signs in or provides a token. An agent can only do what both the connection and the user’s role allow. The card then shows the **Server URL** that agents connect to, with **Copy URL**. Once the switch is saved on, **Connect an agent** opens the **AI agent** setup directly in **Profile → Integrations**. The link shows only when your role has `tokens.manage`. **Read the agents guide** opens [Connect an agent](/guide/agents) for the version you run. Opening Settings needs `settings.read`; the switch itself needs `settings.security`, the permission that also governs registration and single sign-on, because it opens a new way to reach the instance.

From the next request on:

- **`POST /api/mcp` answers.** Before, it and every transfer URL answered `404`, as if they did not exist.
- **The sign-in endpoints answer.** Two documents under `/.well-known/` tell a client where to sign in, and `/api/oauth/register`, `/api/oauth/authorize`, `/api/oauth/token`, and `/api/oauth/revoke` carry the sign-in, with the consent screen at `/auth/connect`. They also answered `404` before. A client can register itself without an account, within [limits](/api/mcp#register-a-client), but a registration gives access to nothing: only a signed-in person who chooses **Allow** connects an agent.
- **People with `tokens.manage` can connect agents** in **Profile → Integrations**: **New connection** offers **AI agent**, the **Connections** list shows the agents they signed in, and an **API token** gets an **Agent access** box.
- **Turning on the server grants no new permissions.** An agent needs its own sign-in or a named API token with **Agent access**. Browser sessions and the legacy upload token cannot call MCP.

## What an agent can do

An agent acts as the account that connected it, and three things bound it:

- **The actions that person allowed** when connecting. For an agent that signed in, they can change these afterwards.
- **The account's role, checked on every call.** An agent can never do what its owner's role does not allow, and a role change applies at once.
- **The owner's account.** Agents work with that account's files, folders, tags, short links, upload profiles and settings. Other accounts' content needs [administration through MCP](#administration-through-mcp). **Manage invites** can cover everyone's invites if the owner holds `invites.manage`.

The actions a person can allow, as the consent screen and the token form name them:

| Action                      | Scope            | Lets the agent                                                                                                                              | Role permissions it uses                                                                                     |
| --------------------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| **Upload files**            | `files:upload`   | Upload files and create pastes; with **Read file contents**, extract archives and create them                                               | `files.upload`, `pastes.create`; archives also need `files.read`, and extracting `folders.manage`            |
| **Read files**              | `files:read`     | List and search files, folders, and tags                                                                                                    | `files.read`                                                                                                 |
| **Read file contents**      | `files:content`  | Read files and what is inside archives, and get download links, private files included                                                      | `files.read`                                                                                                 |
| **Organize files**          | `files:organize` | Manage folders and tags, move and tag files, set or cancel file expiry                                                                      | `files.update`, `folders.manage`, `tags.manage`                                                              |
| **Change sharing**          | `files:share`    | Change visibility and passwords, share folders                                                                                              | `files.share`, `folders.manage`, `folders.share`                                                             |
| **Delete files**            | `files:delete`   | Delete files permanently                                                                                                                    | `files.delete`                                                                                               |
| **Read short links**        | `urls:read`      | List short links                                                                                                                            | `links.read`                                                                                                 |
| **Manage short links**      | `urls:write`     | Create and delete short links and change their destinations                                                                                 | `links.create` to create, `links.delete` to delete, both to change a destination                             |
| **Change account settings** | `account:write`  | Change the display name, vanity URL, default upload settings, theme, link embed, and avatar, and create, change, and delete upload profiles | `profile.update`, `uploadProfiles.manage`; the theme needs `appearance.personal` and the embed `files.share` |
| **Manage invites**          | `invites:write`  | Create, list and revoke invites. Granting roles also needs **Manage users and roles**                                                       | `invites.create`, `invites.manage` for everyone's invites, `users.roles` to grant roles                      |

**Organize files** with `files.update` lets an agent cancel a file's expiry. Scheduling one also needs **Delete files** (`files.delete`) to delete the file or **Change sharing** (`files.share`) to make it private.

The **Read only** preset includes **Read files**, **Read file contents** and **Read short links**. Together they let an agent export the account if the role has `profile.export`, `files.read` and `links.read`. The [four administration actions](#administration-through-mcp) are available only when you allow administration through MCP. See the [requirements for each tool](/api/mcp#authorization-matrix).

### What Change account settings covers

**Change account settings** is part of the **Everything in my account** preset and a checkbox under **Custom**. It lets an agent do what its owner does under **Profile → Account**, **Profile → Uploads**, and **Profile → Embeds**, and with the **Theme** choice in the avatar menu:

- **Display name, vanity URL, and avatar.** The avatar is an image the agent picks from the account's own files, and an avatar is public. Picking one therefore also needs **Read file contents**, and **Change sharing** when the image is private or has a password.
- **The account's default upload settings:** randomized file URLs, the default expiration, and what it does.
- **Theme** (`appearance.personal`) and **link embed** (`files.share`, and only while the instance [allows personal embeds](./appearance)).
- **Upload profiles:** create, change, delete, and choose the default, including the folder a profile files uploads in (`uploadProfiles.manage`).

The default expiration and upload profiles act on every later upload, so changing them can need more. Setting an expiration length, leaving a profile's expiration to the account, changing which profile is the default, or deleting the default profile also needs **Delete files** (`files.delete`) and **Change sharing** (`files.share`). Setting only the expiration action needs the one that matches it, and making a profile's uploads public needs **Change sharing**. Turning an expiration off or making uploads private needs neither. The [reference](/api/mcp#rules-for-later-uploads) has the details.

It never covers how the account signs in. No agent, whatever it was allowed, can change the email address, the password, passkeys, two-factor authentication, or recovery codes, read or revoke sessions, or delete the account.

A named token whose upload settings are fixed, because it is [bound to an upload profile](/api/authentication#bind-uploads-to-a-profile) or has [settings of its own](/api/authentication#upload-settings-on-a-token), cannot change upload profiles or the account's default upload settings through MCP, even with **Change account settings**: it would otherwise be able to rewrite the settings it uploads with. Its other account settings work.

To keep agents on your instance from any of this, remove the role permission behind it. A role without `profile.update` has no `update_profile` tool, one without `uploadProfiles.manage` cannot touch upload profiles, and one without `profile.export` cannot export. Those permissions also govern what people do in Profile, so removing one removes it for both.

### Archives and exports

Agents extract and create archives through the same code as the library, with the same [limits](/guide/archives#supported-sizes-and-formats). They also share its capacity: Flare runs one archive operation for an account at a time and two in each Flare process, whether a person or an agent started them, so while an agent's operation runs, someone's **Extract all** is refused with **Another archive operation is running. Try again shortly.**, and the other way round.

An agent's export URL works for **15 minutes**. Anyone with the URL can start multiple downloads without signing in while the connection still has export access. Each download builds a fresh ZIP of the account's data, including its files. The URL can appear in the agent's transcript and in [proxy access logs](/hosting/configuration#mcp-server). Keep both private.

### What no agent can do

Without [administration through MCP](#administration-through-mcp), even an administrator's agent cannot manage users, assign roles, access instance settings or the audit log, or work with other accounts' files. It can still manage invites if granted that scope. No agent can create or read API tokens, upload tokens or webhooks, connect or change another agent, or change anyone's sign-in credentials. See the [full restrictions](#what-an-agent-can-never-do-whatever-it-was-granted).

One risk remains and cannot be removed: an agent reads files, and a file can contain text written to steer the agent that reads it. Flare marks file contents as untrusted data for the agent, which lowers the risk without ending it. What a misled agent can do is limited to what its connection allows, so tell the people on your instance to [grant the least that works](/guide/agents#stay-safe).

## Administration through MCP

Administration through MCP lets agents act on the instance itself: manage users and roles, moderate other accounts' files and short links, and change some instance settings. It is a second switch on the **MCP server** card, separate from the server itself, and it is **off on every instance until an administrator turns it on**. It does nothing while the MCP server is off.

### Turn it on

1. Turn on the MCP server and save, as [above](#turn-it-on). The card then shows a second switch, **Allow administration through MCP**, under the server's own.
2. Turn on **Allow administration through MCP**. Under it the card says what it allows: **Agents can manage users, roles, other users’ content and settings only with permission from both the connection and the account’s role.**
3. Choose **Save settings**.

Nothing changes for agents that are already connected: each one that should administer needs a person to grant it an administration permission, which a connected agent can only get by signing in again, and a token only by being created with it. From then on, the [consent screen and the token form](/guide/agents#administer-the-instance) offer an **Administration** group under **Custom** to accounts whose role can use it.

### Who can change it

Only an account that holds `administrator` can turn administration through MCP on or off. For anyone else who can open these settings, the switch cannot be changed and its sentence ends **Only an administrator can change this.** The MCP server switch beside it needs `settings.security`, as before, so someone who can turn the server on cannot by that alone let agents administer the instance. No agent can change either switch: neither setting can be changed through MCP.

### Turning it off removes the administration permissions for good

To turn it off, turn off **Allow administration through MCP**. Flare asks **Turn off administration through MCP?** and says **Saving removes admin permissions from all agent connections and tokens. Turning this back on won’t restore them.** Choose **Turn off**, then **Save settings**; **Cancel** leaves the switch on. Nothing happens until you save, and turning the switch back on before saving asks nothing.

When an administrator turns it off and saves, Flare takes the four administration scopes away from every named token, every agent that signed in, and every sign-in not yet finished, in the same save. Turning it on again gives nothing back: each agent that should administer has to be signed in again, or given a new token. Saving it on also removes any administration permission still stored, so nothing granted before can come back. Download links made for moderation stop working at once and stay dead.

The save takes turns with every grant. A token being created, a consent being allowed, or a sign-in being finished at that moment either completes first and loses its administration permissions with everything else, or sees the switch off: the token or the consent is refused, and an agent finishing its sign-in gets a connection without them, or none if they were all it was granted.

Nothing else about those tokens and connections changes. One left with only other scopes keeps working with them, and one left with none still connects and sees only `get_account`; its owner decides whether to keep it. The audit log records one `mcp.administration.scopesRemoved` event with the number of named tokens, connections, and token pairs that lost a scope, and the reason: `administration-off`, or `administration-on` when saving it on removed leftovers.

While it is off, nobody can give an agent an administration scope: the consent screen, the token form, and **Edit permissions** show no **Administration** group, Flare refuses a sign-in or a token that asks for one, and a credential that still holds one cannot use it. **Manage invites** is not an administration permission and is still offered.

### What each permission lets an agent do

Each tool needs the corresponding permission on the account that connected the agent. A delegated manager's agent can manage only accounts and roles below the manager's highest role and only when the manager holds all their permissions. **Administrator** bypasses the rank check. The [MCP restrictions](#what-an-agent-can-never-do-whatever-it-was-granted) and [last administrator safeguard](./roles#protect-a-recovery-account) still apply. Content moderation and managing everyone's invites are instance-wide, regardless of rank.

| Action                       | Scope            | Lets the agent                                                                                                                                                                                                                               | Role permissions it uses                                                                                                                                                                                   |
| ---------------------------- | ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Manage invites**           | `invites:write`  | Create invites for the account, list and revoke its invites or everyone's. Only invites that grant roles also need **Manage users and roles**.                                                                                               | `invites.create` to create, `invites.create` or `invites.manage` to list or revoke, `invites.manage` for everyone's, `users.roles` to grant roles                                                          |
| **View administration**      | `admin:read`     | List and read users and roles, read settings with secrets hidden, check for updates and search the audit log                                                                                                                                 | `users.read`, plus `users.email` for email status. Roles accept `roles.manage`, `users.roles` or `users.read`. Settings need `settings.read`, plus `settings.email` for email. Audit needs `audit.read`.   |
| **Manage users and roles**   | `admin:users`    | Create and delete users, change names, public IDs, roles and email verification, remove avatars, sign users out, manage roles and grant roles on invites                                                                                     | `users.create`, `users.update`, `users.roles`, `users.email`, `users.sessions`, `users.delete`, `roles.manage`, each for the action it covers                                                              |
| **Moderate content**         | `admin:content`  | Find, read, change sharing on and delete other accounts' files, including private and password-protected ones. List and delete their short links.                                                                                            | `content.read`, `content.update`, `content.delete`                                                                                                                                                         |
| **Change instance settings** | `admin:settings` | Change registration, invite rules, storage, quotas, upload limits, export lifetime, footer credit, OCR, visual search and the classic theme. Change email policy and branding, send test emails, and edit and publish the appearance studio. | `settings.security`, `settings.storage`, `settings.general`, `settings.email`, `appearance.manage`, each for the settings it covers. Changing who can invite through Everyone also needs `invites.create`. |

With **Change instance settings**, `settings.general` lets an agent turn [visual search](./#visual-search) on or off. With `settings.storage`, it can set how long [prepared exports](/hosting/storage#data-exports) stay available, from 1 to 720 hours (default 72). This applies to exports that finish after the change. The 15-minute limit for an agent's export URL stays the same.

A user an agent creates [has no password](./users#accounts-an-agent-creates) and cannot sign in until you set one. Use an invite to let the person choose a password. The [reference](/api/mcp#administration) has every tool, argument and refusal.

### What an agent can never do, whatever it was granted

Some changes would hand out access that outlives the agent's connection. MCP refuses them for every agent, an administrator's included, whatever its scopes:

- **How anyone signs in.** An agent can supply an email address when creating an account, but it cannot change an existing address or set a password. It cannot change single sign-on, passkeys, two-factor authentication or recovery codes. It cannot sign out the account it acts as or require that account to verify its email.
- **Granting key permissions.** No agent can add `administrator`, `settings.security` or `settings.email` to a role, give a role holding one to a user or invite, or exempt an account holding one from email verification. An authorized agent can keep or remove an existing [key permission](./roles#key-permissions).
- **The Everyone role while it holds a key permission.** Everyone applies to every account, and you can give it `settings.security` or `settings.email` in Roles. Do that, and every new account would hold it, so agents can no longer create users or invites, open registration, or let everyone invite, and no agent sees any invite's link until you take it off again.
- **Code in visitors' browsers and the instance's look outside the studio.** Custom head HTML and CSS, logos, the favicon, and appearance packs change only in the browser.
- **Mail delivery and SSO trust.** An agent cannot change the SMTP connection, the public address used in email links or whether Flare accepts verified addresses from SSO.
- **The MCP settings.** Neither switch on the **MCP server** card.
- **Secrets.** No agent reads an S3 key, the single sign-on client secret, or the SMTP password, and a saved S3 key is never sent to a new bucket or endpoint: changing the destination needs both keys in the same call.
- **Credentials.** API tokens, upload tokens, webhooks, and agent connections.
- **The account it acts as.** An agent cannot delete it, and setup is not reachable.

### What a misled agent can still do

An agent that administers the instance also reads text other people wrote: file contents, names, invite notes, audit details. That text can be written to steer it, and nothing removes that risk. Within the rules above, here is what a misled agent with these permissions could still do that lasts after its connection ends:

- **Create an account or an invite with any role that holds no key permission**, including a role with other powerful permissions, such as managing users or moderating content.
- **Change what such roles allow.**
- **Open registration**, so anyone can create an account.
- **Point storage at another bucket with new keys**, which sends every later upload there.
- **Change the reply-to and support addresses** that account emails carry (`reply_to` and `branding.support_address`), so a person who replies to such an email reaches whoever the agent set. It cannot change the server the mail is sent through or the links in it.

That is what **Manage users and roles** and **Change instance settings** mean. The [audit log](#review-what-agents-did) is where such a change is found afterwards.

### What bounds it

- **Nothing is granted by default.** No preset includes administration permissions or **Manage invites**. Choose them under **Custom**. The **Administration** group follows **Account** and warns that these permissions cover other accounts and the instance. The consent screen and **Edit permissions** also explain the 30-day limit on connections with these permissions.
- **The client decides when to ask for confirmation.** Flare marks tools that change users, roles, settings or moderated content as destructive. `create_invite` with roles and `send_test_email` both count as administration writes without the destructive hint.
- **A rate limit of its own.** An account can make 30 administration changes a minute through MCP, across all its tokens and connections. A call to a tool the connection may use counts even if it then fails or is refused, for example because the account it names ranks above the role.
- **A short lifetime.** A signed-in connection that holds an administration scope ends 30 days after authorization, even if the agent uses it every day. Removing all administration scopes before then leaves an ordinary connection. Once the connection expires, the agent must sign in again. The consent screen shows **This connection ends on** and the date, and **Connections** shows **Ends** and the date. Named tokens with an administration scope must expire within **90 days**.
- **Granted only when connecting.** **Edit permissions** can remove an administration scope from a connected agent but never add one. One the agent does not hold is locked with **Connect the agent again to grant this.**: disconnect it and sign it in again instead.
- **The switch stops new calls, not ones already running.** Turning administration off ends stored permissions and refuses every later call, but a call in progress, such as one that deletes up to 50 files of another account, completes.
- **Everything is audited.** Every call is an `mcp.` event with the token or connection that made it, which you can filter in the audit log, and which an agent with **View administration** can search with `search_audit_log`.

Use a separate connection for administration, apart from the agent you use for your own files, and give it only the scopes the task needs: **View administration** alone for questions about the instance, **Moderate content** for a cleanup. A connection that reads files other people uploaded is the one most likely to meet text written to mislead it, so it should hold the least.

## Decide who can connect agents

Signing an agent in and creating a token for one both need **Manage API tokens** (`tokens.manage`). Everyone grants that permission on a new instance, which means every account can connect agents once the switch is on. Without it, the consent screen says **Ask an administrator for permission to connect agents.** and offers only **Cancel**.

To limit it, remove `tokens.manage` from Everyone in [Roles](./roles) and grant it through a role you assign. The same permission covers ordinary API tokens, the account upload token, and screenshot tool connections, so those are limited with it.

Removing `tokens.manage` later stops a person from connecting more agents. It does not disconnect the agents they already have, and it hides **Connections**, so they can no longer edit or disconnect those themselves. To stop them:

- **Agents that signed in:** revoke the person's sessions under [Users](./users#revoke-browser-sessions). That signs them out of every browser and disconnects every agent they signed in. **Sign out everywhere else** in their own **Profile → Security** does not disconnect agents.
- **Agents with a token:** tokens are not touched by revoking sessions. Remove the permissions the agent uses, such as `files.read`, from the person's role, or give `tokens.manage` back long enough for them to delete the token.

## See who has connected agents

Connections belong to accounts. Each person sees their own in **Profile → Integrations → Connections**; selecting one opens **Edit permissions**, with **Disconnect**. There is no list of every account's agents, and an administrator cannot open another person's list.

What you can see is the [audit log](./audit): every connection made, edited, and ended is an event in the `authentication` category, as [described below](#review-what-agents-did).

Each account can have 50 agents signed in at once, and separately 50 active named tokens.

## The server address

The **Server URL** is the instance's public address, from [`NEXTAUTH_URL`](/hosting/configuration#core-environment-variables), followed by `/api/mcp`. Without `NEXTAUTH_URL`, the card shows the address your browser is using. Links and the upload and download URLs that agents receive are built from the same address, so it has to be reachable from the computers agents run on.

Sign-in depends on this address more than tokens do. Flare tells clients to sign in at `NEXTAUTH_URL` and issues access for that address only, so **clients must connect to exactly the Server URL**. A client that reaches the instance under another name or port is refused sign-in. A reverse proxy in front of Flare must also [pass `/.well-known/` to it](/hosting/reverse-proxy#agent-sign-in).

When the address is not a public HTTPS one, the card adds a note: **Claude and ChatGPT on the web need a public HTTPS address. Local clients such as Claude Code, Cursor and VS Code can use this one. Links that Flare gives agents use it too.** Claude and ChatGPT on the web connect from their vendors' servers, not from your network. The links and upload URLs Flare gives agents use this address, so agents must be able to reach it. Flare treats an address as public when it uses `https` and its host is not `localhost`, an address in a private or link-local range, a name without a dot, or a name ending in `.local`, `.internal`, `.lan`, or `.home.arpa`. On such an instance **Connect an agent** shows people no steps for Claude or ChatGPT and says why. An instance on a private network works for clients that run on that network.

## Turn it off

Turn **Enable the MCP server** off and choose **Save settings**. From the next request:

- `/api/mcp`, every upload and download URL, the sign-in endpoints, and the consent screen answer `404`.
- **AI agent** in **New connection** and the **Agent access** box disappear from Profile.
- Creating a token with Agent access is refused: `The MCP server is turned off on this instance, so tokens cannot have Agent access.`

Turning off the server leaves tokens, connections and administration scopes in place. **Time offline counts toward expiry.** Signed-in agents can't renew access while the server is off. Each refresh token expires 90 days after Flare issued it. A connection that still holds an administration scope ends 30 days after authorization, even if its refresh token has time left. Named tokens keep their own expiry dates.

When you turn the server back on, valid credentials can reconnect. Expired connections need a new sign-in. While MCP is off, named tokens still work on the [REST API](/api/authentication#scope-reference) for their supported scopes. To end access permanently, the owner can disconnect the agent or revoke the token. To remove administration scopes across the instance, turn off [administration through MCP](#administration-through-mcp).

## Review what agents did

Every tool call an agent makes is recorded in the [audit log](./audit). Open **Filters**, set **Category** to `mcp` and choose **Apply filters**. The category appears after the first recorded call.

- **Action** is `mcp.` and the tool, such as `mcp.read_file`, `mcp.set_file_sharing`, or `mcp.delete_files`. The tools this page describes above are `mcp.extract_archive`, `mcp.create_archive`, `mcp.export_account`, `mcp.update_profile`, `mcp.save_upload_profile`, and `mcp.delete_upload_profile`. The invite and administration tools are recorded the same way, from `mcp.list_invites` to `mcp.update_instance_appearance`, with the invite, user, role, or settings section as the target. A moderator mode call is recorded under its tool, such as `mcp.delete_files`, with the other account's file as the target.
- **Outcome** is `success`, `denied` when the connection or the role did not allow the call, or `failure`.
- The actor is the account. The event's details carry the ID of the token used, or `connection:` and the connection's ID for an agent that signed in, never a secret. The target is the file, folder, tag, short link, or upload profile, or the account itself for a settings change or an export.
- `mcp.administration.scopesRemoved` means saving the administration switch took administration scopes from tokens and connections. Its details give the `count` of named tokens, connections, and token pairs and the `reason`, `administration-off` or `administration-on`.
- Downloads and uploads through the temporary URLs agents receive appear as `mcp.transfer.download` for a file, `mcp.transfer.archive-entry` for one file inside an archive, `mcp.transfer.upload`, and `mcp.transfer.export` for an account export. An `mcp.export_account` event means an agent asked for an export URL; the `mcp.transfer.export` event that follows means the export was downloaded.

The changes themselves also appear as the usual events, such as `file.create`, `user.update`, or `upload_profile.create`, in their own categories. To see what agents changed in the instance, filter **Category** to `mcp` and look for the administration tools, or search by **Action**, such as `mcp.update_instance_settings`. The [reference](/api/mcp#audit) has the details.

<Screenshot src="/screenshots/agents/audit-mcp.webp" alt="Audit log filtered to the mcp category: a denied MCP delete files call, then successful set file sharing, search files, tag files, move files and upload file events by Alex Morgan, with resize.py, 2 files, lavender-hills.jpg and release-notes.md as targets" caption="The read-only agent was refused when it tried to delete a file. This earlier view shows the fields now under Filters." />

Connecting is recorded in the `authentication` category, beside the sign-ins of people. Set **Category** to `authentication` and choose an **Action**, or search for `agent_connection` or `oauth`:

| Action                        | What happened                                                                                                                                                                                                                                                                                                                                    |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `agent_connection.create`     | A person allowed an agent, and it connected. The event names the account, the name the client gave itself, and the scopes granted.                                                                                                                                                                                                               |
| `agent_connection.updateMany` | A connection was edited or ended. The details show the scopes before and after, and for an ending its `revokedReason`: `disconnected` by its owner, `revoked` by the client, or `replay` or `code-reuse` when Flare ended it itself, or `expired` for an administration connection past its 30 days that saving the administration switch ended. |
| `agent_connection.revokeAll`  | Every agent an account had signed in was disconnected because the account was signed out everywhere. The details give the count.                                                                                                                                                                                                                 |
| `oauth.token` with `denied`   | An old sign-in credential of an agent was used again, and Flare ended that connection. This can mean a copy of the credential was taken, so it is worth asking the account's owner about.                                                                                                                                                        |
| `oauth.register`              | A client registered itself. Anyone can, so these alone mean little; a burst of refused ones from one address is the registration limit at work.                                                                                                                                                                                                  |
| `oauth.authorize`             | A browser started a sign-in, a request was refused, or a person answered the consent screen.                                                                                                                                                                                                                                                     |

An agent renewing its access, which a busy one does about once an hour, is not recorded.

## For operators

No environment variable turns the server on, and it runs inside Flare: there is no extra process or port. The upgrade adds five database tables. [Configuration](/hosting/configuration#mcp-server) covers the public address, reverse proxies and their logs, and browser-based clients; [reverse proxy](/hosting/reverse-proxy#agent-sign-in) covers what sign-in needs from a proxy; the [upgrade note](/hosting/maintenance#mcp-server) covers the migrations and rollback.
