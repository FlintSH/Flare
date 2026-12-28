---
title: Troubleshooting
description: What Flare's error messages mean and how to fix them, from a container that won't start to failed uploads.
---

# Troubleshooting

If you can still sign in as an administrator, look at **Settings → Maintenance** first.

## Flare won't start

If Docker keeps restarting the container, one of these logs usually tells you why:

```sh
docker compose logs --tail=150 flare
docker compose logs --tail=100 db
```

With a different Compose file, `flare` and `db` may have [other names](./maintenance).

Flare's log may only say `Database not ready yet. Trying again...` for two minutes before it gives the reason.

### Can't reach database server (P1001)

Check the host in `DATABASE_URL`. In Compose it should be `db`, the database's service (`localhost` would be Flare's own container).

If `db` logs `database files are incompatible with server` or, from `postgres:18` on, `in 18+, these Docker images are configured to store database data`, it got a newer PostgreSQL version. Put the old image tag back and follow [PostgreSQL upgrades](./maintenance#postgresql-upgrades).

### Authentication failed against database server (P1000)

The database keeps the `POSTGRES_PASSWORD` from its first start. If you've changed it since, put the old one back and run `docker compose up -d`, or give the database the new one. This command asks for it twice:

```sh
docker compose exec db psql -U flare -d flare -c '\password flare'
```

::: warning Don't delete the volume
`docker compose down -v` deletes the whole database and every upload.
:::

### Failed to run migrations (P3018, P3009)

This shows you which migration failed and why:

```sh
docker compose logs flare | grep -A 20 P3018
```

If it prints nothing, look for `P3009`, which names the migration too. The container may have been killed after PostgreSQL finished it. Compare your database with `prisma/migrations/NAME/migration.sql` in the repository. If the changes are already there, use `--applied` instead of `--rolled-back` below.

Otherwise, PostgreSQL has undone the migration, but every start ends in `P3009` until you mark it as rolled back. [Back up the database](./maintenance#make-a-backup), fix the cause and run this:

```sh
docker compose run --rm flare bun x prisma migrate resolve --rolled-back NAME &&
  docker compose up -d
```

If you can't fix the cause, or can't tell whether the changes are there, [go back to the old version](./maintenance#rollback) with the dump from before the update. Never reset the database: that deletes everything in it.

### 502 Bad Gateway

Either [Flare isn't running](#flare-won-t-start), or your reverse proxy has the wrong address. It should be `127.0.0.1:3000` on the same server, or `flare:3000` from a container on the same Compose network.

## Files or accounts are missing

If you get the setup page again, don't fill it in. Flare is connected to a new, empty database:

- Compose creates one when you change `name:` in the Compose file or, without a `name:`, rename its folder. If `docker volume ls` still lists the old volumes, run `docker compose down`, change the name back and run `docker compose up -d`.
- Flare creates one if the database in `DATABASE_URL` doesn't exist, for example because [a `?` is missing](./configuration#database-connections). Correct the address and run `docker compose up -d`.

If only files are missing, look up what's mounted at `/app/uploads`. If that used to be another volume or folder, your older files are still in it. Copy the newer files from the current one into it, then mount it again.

If nothing is mounted there, files are gone as soon as the container is replaced, and only [a backup](./maintenance#restore) brings them back. Mounting a folder replaces the container too, so first run `docker compose stop flare` and `docker compose cp flare:/app/uploads .`, and then mount that copy as `./uploads:/app/uploads`.

Somebody may also have changed **Settings → Storage**. The older files are then [in the old storage](./storage#changing-backend-or-bucket), and S3 says `NoSuchKey`.

## You can't log in or save

| What's wrong                                                    | What to do                                                                     |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| The only administrator has lost their password or authenticator | [Reset both in the database](../admin/roles#get-back-in-through-the-database)  |
| Nobody can log in with single sign-on                           | [Use a password](../admin/sso#if-sign-in-fails) at `/auth/login?local=1`       |
| People are stuck on **Confirm your email**                      | [Turn verification off](../admin/email#if-nobody-can-sign-in)                  |
| A theme or custom CSS hides the page                            | [Open Settings without it](../admin/appearance#recover-an-unusable-appearance) |

### Cross-origin requests are not allowed

The address in your browser isn't the one in `NEXTAUTH_URL`, so you can't save or upload anything. Both have to match exactly, from `https://` to the port. Even `http://127.0.0.1:3000` and `http://localhost:3000` count as different.

If `NEXTAUTH_URL` is right, open Flare at that address. If it isn't, change it to the whole address, like `https://files.example.com`. A new hostname breaks everybody's passkeys, so [read this](./reverse-proxy#move-to-a-new-domain-or-hostname) before you go on. Then run `docker compose up -d` and choose [**Download again**](../guide/screenshot-tools) for ShareX and other tools.

### Couldn't sign in. Try again.

Look for the line with `Unhandled server error` in Flare's log. If it isn't there, you've probably opened `http://` while `NEXTAUTH_URL` says `https://`.

If nobody can sign in, it's usually the database or [an email setting](../admin/email#if-nobody-can-sign-in).

If it only hits people with an authenticator, `NEXTAUTH_SECRET` has changed. Put the old one back. If [you've lost it](./maintenance#encryption-keys), they need a passkey or a recovery code. [Turn email off](../admin/email#if-nobody-can-sign-in) first if your Flare sends any, or the code may get used up without letting them in.

### Couldn't load this page

If every page says this, Flare can't read [its database](#flare-won-t-start) or [an email setting](../admin/email#if-nobody-can-sign-in). Docker will call the container healthy anyway, so look for the line with `Unhandled server error` in the log.

## Uploads fail

### Upload could not be completed

Look in Flare's log for the reason. `ENOSPC` means the disk is full. With a bucket, look the code up under [S3 errors](#s3-errors).

### The upload is larger than the server's request size limit

Your reverse proxy refused the upload, often with `413 Request Entity Too Large`. [Raise its limit](./reverse-proxy#upload-size-and-time-limits).

### File type mismatch

The file extension doesn't fit what's in the file. [Correct it](../guide/uploading#when-a-file-is-refused), then upload the file again.

### Too many requests

This `429` goes away after a minute, and `Too many sign-in attempts` after 15.

If several people get this at once, Flare probably sees the same IP address for all of them. Behind nginx, add [the `X-Real-IP` line](./reverse-proxy#nginx). Behind Cloudflare, set [`FLARE_CLIENT_IP_HEADER`](./reverse-proxy#behind-cloudflare-or-another-cdn).

### EACCES: permission denied

The files were restored or copied as another user. [Make user 1001 their owner](./storage#local-storage).

## The CPU is always busy {#the-processor-cpu-is-always-busy}

Flare [reads the text in every new image](../admin/#reading-text-in-images-and-visual-search), which can take a whole core. You can turn that off with **Read text in images** under **Settings → General**. Images that are already waiting still get read, unless you also run `docker compose restart flare`.

## Link previews are wrong or old

Most apps fetch the preview from their own servers. That only works if the file is public and its link opens over HTTPS without a login, VPN or bot check.

To see the card Flare makes for them, add `/embed` to the link and view the page's source.

| What you find                       | What it means                               |
| ----------------------------------- | ------------------------------------------- |
| A `404`                             | The file is private or has expired          |
| Addresses that start with `http://` | `NEXTAUTH_URL` should start with `https://` |
| Addresses with another host         | Your proxy doesn't pass on `Host`           |

Messages you've sent usually keep their preview. If you paste the link again, Discord and Slack show the old one for about 30 minutes and Facebook for up to 30 days. Add `?v=2` to the link to get a new one right away.

If only WhatsApp or Signal shows no picture, it's probably too big: WhatsApp wants it under 600 KB, Signal under 1 MB.

## S3 errors

Press **Test storage** in **Settings → Maintenance** to see what your provider says. After a failed upload, the code is in Flare's log. If the test passes but your browser can't reach the bucket, [the endpoint isn't public](./storage#s3-r2-and-minio).

### SignatureDoesNotMatch

You may also see `The request signature we calculated does not match the signature you provided`. Either the secret access key is wrong, or a proxy in front of your storage [changes `Host`](./storage#s3-r2-and-minio).

### AccessDenied

You may also see `Access Denied` or, on AWS, `is not authorized to perform`. Check the bucket's name, and whether the key has [all the rights Flare needs](./storage#s3-r2-and-minio) in it.

`Request has expired` only means the link was too old. Links to the bucket work for up to six hours, so open the file in Flare again.

::: warning Don't make the bucket public
Anyone who has a private file's address in the bucket could then open it.
:::

## Search models can't be downloaded

If **Settings → General** says `Download failed`, open **Existing files** there. The reason comes right after `The OCR model could not be downloaded` or `The visual search model could not be downloaded`. If the connection is blocked, allow HTTPS to `huggingface.co` and the servers it redirects downloads to, or [copy the models over yourself](./configuration#models-without-internet-access).

## Ask for help

Ask on [Discord](https://discord.gg/mwVAjKwPus), or open a [GitHub issue](https://github.com/FlintSH/Flare/issues) if you've found a bug. Report security problems [in private](https://github.com/FlintSH/Flare/security/policy).

Say which version you're running, how you installed it, what you did and what the log says. Attach the file from **Settings → Maintenance → Diagnostics → Download JSON**. It has no secrets, account names or file paths, but the log might, so take out passwords, tokens, database URLs and private links before you post it.
