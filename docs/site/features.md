---
title: Features
description: Explore everything Flare can do, with practical guides for each capability.
---

# Features

Everything Flare does. Pick one to see how it works.

## Share

- [File uploads](./guide/uploading): Choose files or a folder on **Upload**, drop either anywhere on the dashboard, or paste files. Pause and resume parallel transfers in the corner panel or on **Upload**. Copy links or open folders as they finish. Large files upload in adaptive chunks and folders keep their subfolders.
- [Paste anywhere](./guide/moving-around): Paste a file or text across the dashboard to upload it or open a draft in Paste. Shorten web addresses in Links.
- [File and link sheets](./guide/moving-around): Open a file to preview it, copy its link, or change its access, password, expiry, folder and tags. Open a short link to change its destination, check its clicks or download its QR code.
- [Rich previews](./guide/sharing): Images, video, audio, PDFs, CSV and TSV tables, plain text, and syntax-highlighted code, each under the file’s name, type, size, and actions.
- [Sharing controls](./guide/sharing): Public or private access, password protection, expiring links, and view/download counts.
- [Embeds & link previews](./guide/embeds): Show an image or video on its own where a link is pasted, with a frame from the video when available, or a card you write with placeholders, an author line, and an accent color.
- [Pastes & code](./guide/pastes): Write or paste text in an editor that highlights it like the share page, then share it as a file with the same options as an upload.
- [Short links](./guide/short-links): Create a short URL on your domain with an ending of your choice, change where it leads later, and follow its click count.
- [Screenshot tools](./guide/screenshot-tools): Connect ShareX, iTake, Flameshot, Spectacle or a Bash script. Each connection has its own token and upload settings. **Download again** replaces the file and token on that connection.

## Organize

- [Search everything](./guide/moving-around): Ctrl+K or ⌘K anywhere on the dashboard opens one search for your files, links, folders, pages and settings, by the words you’d use, such as “sharex” or “2fa”, and starts things such as a new folder, a tool connection or an invite.
- [Folders & subfolders](./guide/folders): Give files a home, create a folder right where you pick one, move files or whole folders, and share direct public contents in a folder gallery. Keep the contents or delete the entire folder tree.
- [Tags & automatic rules](./guide/tags): Create a tag where you pick one, edit tags across a retained selection, filter by a tag, and tag files automatically by filename or extracted image text, including files you already have. Delete a tag alone or with all files carrying it.
- [Rename a file](./guide/library#rename-a-file): Change the name on the share page and in downloads while keeping existing links working.
- [Search & filters](./guide/library): Find files by name, OCR text, or what they show. Type, access, tag and upload date filters sit in the same search field as tokens, from one Filter panel or by typing them.
- [Continuous file timeline](./guide/library): Scroll through every matching file and use a quiet date rail to jump into your upload history.
- [Bulk actions](./guide/library#work-with-several-files): Select up to 100 files, even across a long scroll, and move, tag, change access and expiration, archive or delete them together.
- [Image gallery](./guide/library): Browse images by month, see video frames when available, open the lightbox, and navigate with keyboard arrows or touch.
- [Archives](./guide/archives): Browse ZIP, TAR, TAR.GZ/TGZ and GZIP files. Preview images, video, audio and text inside them. You can also extract files or create ZIP and TAR.GZ archives within the [size and file count limits](./guide/archives#supported-sizes-and-formats).
- [Visual search](./admin/#visual-search): Find images and videos by describing them, with a model that runs on your server. Optional.
- [OCR](./admin/#background-image-ocr): Read the text in images, on your server, for searching and automatic tagging. Older images can be read again from Settings.

## Personalize

- [Upload profiles](./guide/upload-profiles): Set a Default for every upload and keep named profiles with access, expiration, folder, tags, file naming, and share page style. Save them straight from the Upload page.
- [Appearance studio](./admin/appearance): Preview and publish your identity, light/dark palettes, typography, and shared-page layout.
- [Portable profiles & packs](./admin/appearance): Export [upload profiles](./guide/upload-profiles#export-to-file-and-import) and appearance designs to files. An imported profile leaves out tags and folders the new account doesn’t have.
- [Your account](./guide/account): Manage your name, avatar, email address, vanity URL, password, and data export. Switch your theme from the avatar menu.
- [Two-factor authentication](./guide/security): Protect password sign-in with authenticator codes (2FA) and keep one-time recovery codes for a lost device.
- [Passkeys](./guide/security): Sign in with your device or security key; optionally require a passkey and save separate emergency recovery codes.
- [Login history & active sessions](./guide/account): Review recent sign-ins and their device details, then sign out one browser or every browser except the one you are using.

## Automate

- [Scoped API tokens](./api/authentication): Give each integration its own revocable permissions, expiration, and optional upload settings.
- [Upload & listing API](./api/files): Use multipart or chunked uploads, list files, and create or manage short links, from servers or, once the instance allows their origin, from web apps in the browser.
- [Signed webhooks](./api/webhooks): React to file.ready events with HMAC signatures, retries, test events, and delivery history.
- [AI agents (MCP)](./guide/agents): Connect Claude Code, Codex, Cursor, Claude, ChatGPT, and other MCP clients to your account by signing in through your browser. They find, read, upload, and organize files, look inside, extract, or create an archive, change account settings, and manage invites within the actions you allow. Where an administrator allows it, they can help administer the instance too.

## Host & administer

- [Instance audit log](./admin/audit): Investigate file activity, background processing, access failures, role changes, and settings with searchable audit events.
- [Maintenance & instance health](./admin/maintenance): Inspect PostgreSQL, storage, tools, and background queues, scan for orphaned or missing objects with safety guards, recalculate drifted quotas, and export redacted diagnostics.
- [Guided setup](./admin/setup): Create an administrator, choose storage and registration policy, then optionally personalize and configure email.
- [Local or S3 storage](./hosting/storage): Use persistent disk or an S3-compatible bucket, with a PostgreSQL database for metadata.
- [Roles & permissions](./admin/roles): Combine permission groups, delegate moderation or design, and protect administrator access with role hierarchy.
- [Invite links](./guide/invites): Let people join a private instance with a link. Set uses, expiry, and roles; see who joined; let members invite within limits.
- [Access & moderation](./admin/users): Manage users, roles, shared storage quotas, registration, and uploaded content.
- [Account email](./admin/email): Optional SMTP delivery, password recovery, address verification, and confirmed email changes.
- [OpenID Connect](./admin/sso): Connect an identity provider, control provisioning, and retain a local administrator recovery route.
- [Backups and upgrades](./hosting/maintenance): Back up the database and files, preserve secrets, upgrade carefully, and diagnose failures.

## Not sure where to start? {#choose-your-starting-point}

| You want to…                                                   | Start here                                                                                                                                                |
| -------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Set up a personal file host                                    | [Docker Compose](./hosting/docker) → [first-run setup](./admin/setup)                                                                                     |
| Run a shared instance                                          | [Roles and permissions](./admin/roles) → [users](./admin/users) → [email](./admin/email) → [backups](./hosting/maintenance)                               |
| Let people join a private instance                             | [Invite links](./guide/invites) → [who can invite](./admin/users#invite-links)                                                                            |
| Send screenshots straight to your domain                       | [Connect a screenshot tool](./guide/screenshot-tools) → [choose its upload settings](./guide/upload-profiles)                                             |
| Share a collection                                             | [Folders](./guide/folders) → [sharing and privacy](./guide/sharing)                                                                                       |
| Decide how your links look in chat apps                        | [Embeds and link previews](./guide/embeds)                                                                                                                |
| Reach a setting or file without knowing where it lives         | [Search, sheets and paste anywhere](./guide/moving-around)                                                                                                |
| Find an older upload in a large library                        | [Continuous scrolling and the date rail](./guide/library#scroll-through-your-library) → [recorded walkthrough](./demos#browse-a-large-library)            |
| Preview files inside large archives, extract, or package files | [Archives](./guide/archives) → [large-archive walkthrough](./demos#preview-files-in-a-large-archive)                                                      |
| Protect your sign-in                                           | [Two-factor authentication and passkeys](./guide/security)                                                                                                |
| Require a passkey instead of password or SSO                   | [Passkey requirement and emergency recovery](./guide/security#require-a-passkey-for-sign-in)                                                              |
| Review sign-ins or sign out a lost device                      | [Login history and active sessions](./guide/account#login-history-and-active-sessions)                                                                    |
| Investigate activity or a failed operation                     | [Instance audit log](./admin/audit)                                                                                                                       |
| Check instance health, clean orphaned files, or inspect queues | [Maintenance & instance health](./admin/maintenance)                                                                                                      |
| Match your own brand                                           | [Appearance studio](./admin/appearance)                                                                                                                   |
| Connect your own software                                      | [API](./api/) → [signed webhooks](./api/webhooks)                                                                                                         |
| Let an AI agent work with your files, archives, and settings   | [Connect an agent](./guide/agents) → [MCP server reference](./api/mcp)                                                                                    |
| Let an AI agent help administer the instance                   | [Administration through MCP](./admin/agents#administration-through-mcp) → [administration tools](./api/mcp#administration)                                |
| Build a web app or PWA on top of your files                    | [Call Flare from a web app](./api/authentication#call-flare-from-a-web-app) → [`FLARE_CORS_ORIGINS`](./hosting/configuration#cross-origin-browser-access) |

## Before you choose Flare {#know-what-you-are-choosing}

- **Flare needs a server.** It runs as an application with PostgreSQL. Local storage also needs a persistent writable disk; an S3-compatible bucket can hold the files instead. Read the [deployment guide](./hosting/) before choosing infrastructure.
- **Private means access-controlled, not end-to-end encrypted.** Private files are limited to their owner and to accounts allowed to read other people's content. [Sharing and privacy](./guide/sharing) has the exact rules, including passwords, folder links, and storage URLs.
- **These docs follow releases.** If a control is missing on an older installation, check the version in **Settings → General**, open [the docs for that release](./versions), and follow the [upgrade guide](./hosting/maintenance).
