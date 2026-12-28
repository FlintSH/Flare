---
title: Deploy on Railway
description: What to set on Railway so that your uploads survive a redeploy and Flare answers on your domain.
---

# Deploy on Railway

Start from the [Flare template](https://railway.com/template/JVT41u?referralCode=R5s8WT), which sets up Flare and PostgreSQL. As soon as Flare is up, [create your account](#create-your-account).

## Set these before you upload

PostgreSQL needs a volume, and so does Flare if you don't use S3. Mount Flare's volume at exactly `/app/uploads`. With any other path, uploads work until the next redeploy, and then they're all gone.

A volume holds 5 GB on the Hobby plan and 50 GB on Pro until you resize it. Once it's full, uploads fail without saying why.

On Railway's trial, Flare stops after 30 days or $5 of usage. Another 30 days later, Railway [deletes your volumes](https://docs.railway.com/pricing/free-plan), unless you've upgraded.

| In the Flare service | What it should be                                                                              |
| -------------------- | ---------------------------------------------------------------------------------------------- |
| `NEXTAUTH_URL`       | The address people open, such as `https://files.example.com`.                                  |
| `PORT`               | The target port Railway shows next to your domain, such as `3000`, or the domain won't answer. |
| Start command        | Empty. If you set one, Flare runs as root.                                                     |

## Create your account

Open `/setup`. The address is public, and the first person to [fill in the form](./docker#create-your-account) becomes the administrator.

Put your password somewhere safe. Railway blocks SMTP on plans below Pro, so there's no password reset by email.

## Redeploy once

Upload a picture, redeploy Flare and open the picture's link. If the picture is gone, correct the volume's path before you upload anything you need.

## Turn on backups

Railway doesn't back up your uploads by itself, and the database only sometimes, even on the Pro plan. Set a schedule for both services under [**Backups**](https://docs.railway.com/volumes/backups) in their settings. `NEXTAUTH_SECRET` [isn't in the backups](./maintenance#encryption-keys), so copy it from Flare's variables to somewhere safe.

Before you update Flare, make a fresh backup of both. Railway's **Rollback** brings back the old version, but not the old database.
