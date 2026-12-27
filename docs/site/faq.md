---
description: Answers to common questions about hosting Flare, privacy, sharing, and integrations.
---

# Frequently asked questions

## Can I host Flare on a static website platform?

Flare needs a persistent Bun server, PostgreSQL, and file storage. A host must support that application model, including background workers. The docs site is static and can be hosted independently. [Choose your deployment](./hosting/).

## Do I need an S3 bucket?

No. Local storage is a good starting point for a single server. Mount a persistent uploads volume and back it up alongside the database. S3-compatible storage is an alternative, not a requirement. [Compare storage options](./hosting/storage).

## Is a public file listed for everyone?

“Public” controls access through its URL; it does not create a public instance directory. Anyone who obtains the file URL can access it unless a password is required. Putting it in a shared folder also exposes it on that folder’s page. [Sharing and privacy](./guide/sharing).

## Can I share a private file by giving someone its password?

No. A private file requires the signed-in owner with `files.read`, or a person with `content.read`. To share with a password, use a public file and add password protection. A folder share never lists private files.

## Does deleting a folder delete its files?

Not unless you ask it to. Files and subfolders move up a level; top-level files become unfiled. If the parent folder is shared, moved public files can become visible through that parent’s link. **Also permanently delete** in the dialog deletes every file and subfolder instead, without undo. [Folder removal](./guide/folders).

## Why are screenshot uploads using unexpected settings?

Check **Profile → Integrations → Connections** and the file your tool uses. A selected profile replaces your Default. Unset profile options come from your account and the instance. The connection's own settings override the chosen profile or your Default. A saved folder is fixed only while it exists and your role can use it.

[Older scripts](./guide/screenshot-tools#older-setups) using your account upload token have no connection row. Check the profile named in the script or your Default under **Profile → Uploads**. See [how Flare applies upload settings](./guide/upload-profiles#understand-the-order-of-settings).

## Can one API token administer the entire instance?

Over the REST API, named tokens support file upload/listing and short-link operations through four scopes. An [AI agent](./guide/agents) that its owner signs in through the browser, or gives a token with **Agent access**, can also read, organize, share, and delete its owner's own files, and change that account's own settings where its owner allowed it, through the MCP server, where an administrator has turned that on. An agent can also manage its owner's invites, and, only where an administrator has turned on [administration through MCP](./admin/agents#administration-through-mcp) and the owner granted it, manage users and roles, moderate content, and change some instance settings. Neither a token nor an agent can manage integrations, grant a key permission, or change how an account signs in. Administrator ownership does not expand a named token’s scope. Each request also needs the owner’s current role permission. [API authentication](./api/authentication).

## Does file.ready mean OCR is finished?

No. The event means the file has been finalized. Optional OCR can finish later. Webhooks deliberately exclude file contents and OCR text. [Webhook contract](./api/webhooks).

## Does an account export replace a server backup?

No. The [account export](./guide/account#export-your-data) includes your files, their folder paths and tag names, and your short links. It leaves out empty folders, upload profiles, credentials and instance settings. If a file's bytes are missing, its record in `user-data.json` has `"entry": null` and the ZIP lists it in `skipped-files.txt`. Unreachable storage fails the export.

To restore the server, keep [coordinated database and storage backups](./hosting/maintenance) and the secrets needed to decrypt credentials.

## Can I change from local storage to S3 later?

The setting can change, but switching it does not copy existing data. Existing files depend on the active provider. Plan and verify a storage migration before changing production settings. [Storage guide](./hosting/storage).

## Can I use SSO with an existing local account’s email?

Matching email addresses do not link accounts. Flare identifies SSO users by issuer and subject, and has no explicit local-account linking flow. Keep a working local administrator login. [Single sign-on](./admin/sso).

## Where do I get help?

Start with [troubleshooting](./hosting/troubleshooting). For a reproducible problem, [open a GitHub issue](https://github.com/FlintSH/Flare/issues) with your version, deployment method, and sanitized logs. For community discussion, [join Discord](https://discord.gg/mwVAjKwPus). Never include tokens, signing secrets, SMTP passwords, database URLs with credentials, or real private files.

## Can I create moderators without giving full administration?

Yes. [Create a role](./admin/roles) with the relevant account/content permissions and assign it in Users. Everyone and additional roles combine additively; there are no explicit deny rules. Delegated role and account management obey hierarchy, while Administrator grants every permission.

## How do people join if registration is closed?

Send them an [invite link](./guide/invites). Administrators create them under **Users → Invites**, and can let other people invite through **Settings → Access → Invites** or a role. Each link can be limited by uses and expiry, can grant roles, and can be revoked at any time. [Who can invite and member limits](./admin/users#invite-links).
