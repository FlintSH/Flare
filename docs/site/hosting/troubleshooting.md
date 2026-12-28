---
title: Troubleshooting
description: What Flare's error messages mean and how to fix them, from a container that won't start to failed uploads, link previews and S3 errors.
---

# Troubleshooting

If you can still sign in as an administrator, open **Settings → Maintenance** first. It checks the database, free disk space, thumbnails, search models and email, and **Test storage** there tries your disk or bucket.

## Flare won't start

If Docker keeps restarting the container, the reason is usually in one of these logs:

```sh
docker compose logs --tail=150 flare
docker compose logs --tail=100 db
```

If your Compose file isn't the one from this handbook, [use its names](./maintenance).

For two minutes, Flare's log may only say `Database not ready yet. Trying again...`, and then it prints the reason. The database's own log usually has it sooner.

### Can't reach database server (P1001)

In Compose, the host in `DATABASE_URL` is the database's service name, `db`. With `localhost`, Flare looks in its own container.

If `db` itself stops with `database files are incompatible with server`, or from `postgres:18` on with `in 18+, these Docker images are configured`, put the old PostgreSQL image tag back and follow [PostgreSQL upgrades](./maintenance#postgresql-upgrades).

### Authentication failed against database server (P1000)

PostgreSQL only reads `POSTGRES_PASSWORD` when it starts with an empty volume. If you've changed it since, put the old one back and run `docker compose up -d`, or give the database the new one. This command asks for it twice:

```sh
docker compose exec db psql -U flare -d flare -c '\password flare'
```

::: warning Don't delete the volume
`docker compose down -v` deletes the whole database and every upload.
:::

### Failed to run migrations (P3018, P3009)

See which migration failed and why:

```sh
docker compose logs flare | grep -A 20 P3018
```

PostgreSQL has undone it, but every start stops with `P3009` until you mark it as rolled back. [Back up the database](./maintenance#make-a-backup), fix the cause, and run this with the migration's name:

```sh
docker compose run --rm flare bun x prisma migrate resolve --rolled-back NAME &&
  docker compose up -d
```

If you can't fix the cause, [go back to the old version](./maintenance#rollback) with the dump from before the update. Never reset the database, because that deletes everything in it.

If the log has no `P3018`, look for `P3009`, which names the migration too. The container may have been killed after PostgreSQL had finished it. When your database already has the changes from `prisma/migrations/NAME/migration.sql` in the repository, use `--applied` instead of `--rolled-back`. If you can't tell, go back to the old version.

### 502 Bad Gateway

Your reverse proxy can't reach Flare. Either Flare isn't running, or the proxy has the wrong address. The right one is `127.0.0.1:3000` on the same server, and `flare:3000` from a container on the same Compose network.

## Files or accounts are missing

If you see the setup page again, don't fill anything in, because Flare is connected to a new, empty database. Compose creates new volumes when you change `name:` in the Compose file, or rename the folder if there's no `name:`. Run `docker compose down`, change the name back and run `docker compose up -d`. `docker volume ls` shows whether the old volumes still exist.

When only files are missing, check that the uploads volume is mounted at `/app/uploads`. Without it, files are gone as soon as an update replaces the container, and only [a backup](./maintenance#restore) brings them back. Also check that **Settings → Storage** names the storage they're on, because [changing it doesn't move them](./storage#changing-backend-or-bucket). On S3, downloading them then ends in `NoSuchKey`.

## You can't log in or save

If the only administrator has forgotten their password or lost their authenticator, [reset both in the database](../admin/roles#get-back-in-through-the-database). If nobody can log in with single sign-on, [use a password](../admin/sso#if-sign-in-fails) at `/auth/login?local=1`. People who are stuck on **Confirm your email** get in once you [turn verification off](../admin/email#if-nobody-can-sign-in). When a theme or custom CSS hides the page, [open Settings without it](../admin/appearance#recover-an-unusable-appearance).

### Cross-origin requests are not allowed

The address in your browser isn't the one in `NEXTAUTH_URL`. Everything up to the port has to match, so `http://127.0.0.1:3000` isn't `http://localhost:3000`. If `NEXTAUTH_URL` is right, open Flare at that address. If not, correct it and run `docker compose up -d`, because `docker compose restart` doesn't read `.env` again. Then [get new files](../guide/screenshot-tools) for ShareX and other tools, which still have the old address. A new hostname also [ends all passkeys](./reverse-proxy#move-to-a-new-domain-or-hostname).

If Flare says `Invalid server URL configuration`, `NEXTAUTH_URL` isn't a whole address like `https://files.example.com`.

### Couldn't sign in. Try again.

The reason is in Flare's log, in the line with `Unhandled server error`. If nobody can sign in, it's the database or [an email setting](../admin/email#if-nobody-can-sign-in). If only people with an authenticator can't, `NEXTAUTH_SECRET` has changed. Put the old one back. Until then, or [if it's lost](./maintenance#encryption-keys), they can use a recovery code or a passkey. If Flare sends email, [turn that off first](../admin/email#if-nobody-can-sign-in), or each code may be used up without letting you in.

If there's no such line, you've probably opened `http://` while `NEXTAUTH_URL` says `https://`.

### Couldn't load this page

If every page says this, Flare can't read its database or [an email setting](../admin/email#if-nobody-can-sign-in). The line with `Unhandled server error` in its log says which. Docker still calls the container healthy, because its check doesn't ask the database.

## Uploads fail

### Upload could not be completed

The reason is in Flare's log. `ENOSPC` means that the disk is full. With a bucket, look up the code under [S3 errors](#s3-errors).

### The upload is larger than the server's request size limit

Your reverse proxy refused the upload, often with `413 Request Entity Too Large`, so [raise its limit](./reverse-proxy#upload-size-and-time-limits).

### Too many requests

This `429` is over after a minute, and `Too many sign-in attempts` after 15. If several people get one of them at once, Flare probably sees the same IP address for all of them. Behind nginx, add [the `X-Real-IP` line](./reverse-proxy#nginx), and behind Cloudflare [`FLARE_CLIENT_IP_HEADER`](./reverse-proxy#behind-cloudflare-or-another-cdn).

### EACCES: permission denied

Files were restored or copied in as another user. Flare runs as user 1001, so [make it their owner](./storage#local-storage).

## The processor (CPU) is always busy

Flare reads the text in every new image, which can take a whole core. It stops when you turn off **Read text in images** in the **Search** card under **Settings → General**. [What both search features need](../admin/#reading-text-in-images-and-visual-search) has numbers.

## Link previews are wrong or old

Most apps fetch previews from their own servers, so the file has to be public, and its link has to open over HTTPS without a login, VPN or bot check. Add `/embed` to the link and view the page's source to see the card Flare sends. If it's a `404`, the file is private or has expired. If its addresses start with `http://`, correct `NEXTAUTH_URL`. If they name another host, your proxy doesn't pass on `Host`.

Discord and Slack show an old preview for about 30 minutes and Facebook for up to 30 days. Add `?v=2` to the link to get a new one. WhatsApp wants pictures under 600 KB, and Signal under 1 MB.

## S3 errors

**Test storage** in **Settings → Maintenance** writes, reads and deletes a small object and shows the provider's answer. If an upload fails, the error code is in Flare's log. Downloads come straight from the bucket, so the browser shows theirs. If **Test storage** passes but the browser can't connect, [the endpoint isn't public](./storage#s3-r2-and-minio).

### SignatureDoesNotMatch

`The request signature we calculated does not match the signature you provided` means that the secret access key is wrong, or that a proxy in front of your storage [changes `Host`](./storage#s3-r2-and-minio).

### AccessDenied

`Access Denied`, on AWS also `is not authorized to perform`, means that the bucket's name is wrong or the key doesn't have [all the rights Flare needs](./storage#s3-r2-and-minio) in it. With `Request has expired`, the key is fine. Links on the bucket work for up to six hours, so open the file in Flare again.

::: warning Don't make the bucket public
Private files would then open for anyone who has their address in the bucket.
:::

## Search models can't be downloaded

`The OCR model could not be downloaded` and `The visual search model could not be downloaded` come with a reason. If your server isn't allowed to connect, open HTTPS to `huggingface.co` and the servers it redirects downloads to, or [copy the models over yourself](./configuration#models-without-internet-access).

## Ask for help

Report bugs as a [GitHub issue](https://github.com/FlintSH/Flare/issues) and ask for help on [Discord](https://discord.gg/mwVAjKwPus). Say which version you run, how you installed it, what you did and what the log says. Report security problems [in private](https://github.com/FlintSH/Flare/security/policy) instead.

Attach the file from **Settings → Maintenance → Diagnostics → Download JSON**. It has no secrets, account names or file paths in it. The log can have them, so take out passwords, tokens, database URLs and private links before you post it.
