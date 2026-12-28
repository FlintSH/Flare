---
title: Features
description: What Flare can do and what's off until you turn it on.
---

# Features

Flare runs on your server and needs a PostgreSQL database.

## Share

- [Uploads](./guide/uploading) of files and folders, up to 100 MB a file by default
- [ShareX, iTake, Flameshot, Spectacle, a Bash script and an Android app](./guide/screenshot-tools)
- [Public, password-protected and private files](./guide/sharing#who-can-open-a-file), with an optional expiry date
- [Share pages](./guide/sharing#what-the-other-side-sees) for images, video, audio, PDFs, tables, code and archives
- [Links that show the picture or video itself](./guide/sharing#what-a-pasted-link-shows) in Discord and other chat apps
- [Pastes, and short links](./guide/pastes) that count clicks

## Organize

- [Search](./guide/library#find-a-file) by name and by the text in images
- [Search by what a picture shows](./admin/#reading-text-in-images-and-visual-search), off by default
- [Folders](./guide/library#share-a-folder) you can share with one link
- [Tags](./guide/library#automatic-tags) you set by hand or with rules
- [Bulk changes](./guide/library#change-or-delete-files) for up to 100 files
- [Unpacking ZIP, TAR and GZIP files](./guide/library#archives), and making ZIP and TAR.GZ ones

## Accounts

- [Sign-up for everybody or by invite](./admin/roles#accounts-and-sign-up), open by default
- [Roles](./admin/roles) with the permissions you choose
- [Quotas](./hosting/storage#limits-and-quotas), off by default
- [Two-factor codes and passkeys](./guide/account#before-you-turn-on-two-factor-or-require-a-passkey)
- [Single sign-on](./admin/sso) with OpenID Connect, off by default
- [Password resets by email](./admin/email), off by default
- [A download of all your files](./guide/account#take-your-files-with-you)

## Automate

- [An API](./api/) for scripts, and for web apps you allow
- [Webhooks](./api/webhooks) for new files
- [An MCP server](./guide/agents) for Claude Code and other agents, off by default

## Host

- [Docker](./hosting/docker) on AMD64 and ARM64, or [Railway](./hosting/railway)
- [Local or S3 storage](./hosting/storage)
- [Your own name, logo, colors and CSS](./admin/appearance)
- [An audit log](./admin/audit)

Files aren't end-to-end encrypted. [Whoever runs the server can read them](./guide/sharing#who-can-open-a-file), private ones too.
