---
title: Features
description: What Flare can do, and what's off by default.
---

# Features

Flare is a free, open-source file host that runs on your own server with a PostgreSQL database. Anything with a \* is off by default.

## Share

- [Files and folders](./guide/uploading), up to 100 MB a file by default
- [The GPS location is removed](./guide/uploading#where-a-photo-was-taken) from photos and videos you upload
- Setups for [ShareX, iTake, Flameshot and Spectacle](./guide/screenshot-tools), plus [an Android app](./guide/screenshot-tools#ember-on-android) and a Bash script
- [Public, private and password-protected files](./guide/sharing#who-can-open-a-file), which Flare can delete on a date you choose
- [A page for each file](./guide/sharing#what-the-other-side-sees), which shows images, video, audio, PDFs, CSV files, code and archives
- [Direct links](./guide/sharing#who-can-open-a-file) to the file itself
- [Previews](./guide/sharing#what-a-pasted-link-shows) in Discord, Slack and other chat apps
- [Pastes](./guide/pastes) with syntax highlighting
- [Short links](./guide/pastes#short-links) that count clicks

## Organize

- [Search](./guide/library#find-a-file) by name, by the text in images or by [what a picture shows](./admin/#reading-text-in-images-and-visual-search)\*, like `red car`
- Folders you can [share with one link](./guide/library#share-a-folder)
- [Tags](./guide/library#automatic-tags), by hand or with rules
- Move, tag or delete [up to 100 files at once](./guide/library#change-or-delete-files)
- [Unpack and create](./guide/library#archives) ZIP and TAR.GZ archives

## Accounts

- Anyone can [sign up](./admin/roles#accounts-and-sign-up) by default. You can make it invite-only.
- [Roles](./admin/roles) and [an audit log](./admin/audit)
- [Storage quotas](./hosting/storage#limits-and-quotas)\*
- [Two-factor codes and passkeys](./guide/account#before-you-turn-on-two-factor-or-require-a-passkey)
- [Single sign-on](./admin/sso)\* with OpenID Connect
- [Password resets by email](./admin/email)\*
- [A ZIP export](./guide/account#take-your-files-with-you) of all your files

## Automate

- [An API](./api/) for scripts, and for web apps you allow
- [Webhooks](./api/webhooks) for new files
- [An MCP server](./guide/agents)\* for Claude Code and other agents

## Host

- [Docker](./hosting/docker) (AMD64 and ARM64) or [Railway](./hosting/railway)
- [Local or S3 storage](./hosting/storage)
- [Your own name, logo, colors and CSS](./admin/appearance)

Files aren't end-to-end encrypted. The person who runs the server [can read them](./guide/sharing#who-can-open-a-file), private files included.
