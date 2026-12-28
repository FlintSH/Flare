---
title: Deploy on Railway
description: What to set on Railway so that uploads survive a redeploy and Flare answers on your domain.
---

# Deploy on Railway

Start from the [Flare template](https://railway.com/template/JVT41u?referralCode=R5s8WT), which sets up Flare and a PostgreSQL database.

## Set these before you upload

- With local storage, the Flare service needs a volume at exactly `/app/uploads`. With any other path, the next redeploy deletes every upload. PostgreSQL needs a volume too.
- A volume holds 5 GB on the Hobby plan and 50 GB on Pro until you resize it. When it's full, uploads fail without saying why.
- `NEXTAUTH_URL` has to be the address people open, such as `https://files.example.com`.
- `PORT` and your domain's target port have to be the same number, such as `3000`, or the domain won't answer.
- Leave the start command empty, because one set there replaces the image's own and Flare would run as root.

## Create your account

Open `/setup` as soon as Flare is up, because the address is public and whoever [fills in the form](./docker#create-your-account) first becomes the administrator.

Flare sends email over SMTP, which Railway only allows from its Pro plan up. On a smaller plan nobody can reset a forgotten password by email, so save yours.

## Redeploy once

Upload a file, redeploy Flare and open the file's link again. If it's gone, correct the volume's path before you upload anything you need.

## Turn on backups

Railway doesn't back up your uploads by itself, and often not the database either, even on its Pro plan. Set a schedule for both services under [**Backups**](https://docs.railway.com/volumes/backups) in their settings. Save `NEXTAUTH_SECRET` somewhere else as well, because [it isn't in the backups](./maintenance#encryption-keys).

Make a backup of both before you update Flare, too. Railway's **Rollback** brings back the old version, but not the old database.
