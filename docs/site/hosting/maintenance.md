---
title: Backups and upgrades
description: Back up Flare, update it, go back to the version you had, and restore it on another server.
---

# Backups and upgrades

To get Flare back when a disk dies, you need a dump of the database, the uploaded files, `compose.yaml` and `.env`. The commands only work in the folder with `compose.yaml` and use the names from [Deploy with Docker](./docker#_1-start-flare). With another Compose file, put in its names:

| In the commands           | From Flare's repository         | From Flare's README up to 2.0 |
| ------------------------- | ------------------------------- | ----------------------------- |
| services `flare` and `db` | `app` and `postgres`            | the same                      |
| database user `flare`     | the same                        | `flareuser`                   |
| database `flare`          | the same                        | `flaredb`                     |
| volume `flare_uploads`    | `FOLDER_uploads`                | the folder `./uploads`        |
| `compose.yaml` and `.env` | `docker-compose.yml` and `.env` | only `docker-compose.yml`     |

## Make a backup

Dump the database before you copy the files, otherwise uploads that come in between are missing from the copy. You can leave Flare running, because it never changes a stored file. Only files that are deleted or expire before the copy gets to them are missing from it, and after a restore Flare lists them but can't open them. To avoid that too, run `docker compose stop flare` before the block and `docker compose start flare` after it. An account export is no substitute, since Flare can't import one.

Look up the volume's name with `docker volume ls` first. If it isn't `flare_uploads`, write yours after `src=`, here and under [Restore](#restore). With a wrong name, Docker creates an empty volume, and you back up nothing without seeing an error. If your uploads are in your own folder, run `sudo cp -a uploads/. backups/uploads/` instead of the last command.

```sh
mkdir -p -m 700 backups backups/uploads
docker compose exec -T db pg_dump -U flare -d flare -Fc \
  --exclude-table-data='"Thumbnail"' > "backups/$(date +%F-%H%M).dump" &&
  cp compose.yaml .env backups/ &&
  docker run --rm \
    --mount type=volume,src=flare_uploads,dst=/from,readonly \
    --mount "type=bind,src=$PWD/backups/uploads,dst=/to" \
    alpine:3.22 sh -c 'apk add -q rsync && rsync -a --exclude=/.models --exclude=/.exports --exclude=/.parts /from/ /to/'
```

This leaves out thumbnails and search models, which Flare makes or downloads again, and also data exports and unfinished uploads. The next time, it only copies new files. If `compose.yaml` mounts other files, such as the one for `FLARE_EMAIL_ENCRYPTION_KEY_FILE`, copy those too.

To do this every night, save the block as `backup.sh` in the same folder and add this line with `crontab -e`, with your folder's path. Old dumps stay until you delete them.

```text
0 3 * * * cd /srv/flare && sh backup.sh
```

Copy `backups` to another machine and guard it like a password, because whoever has it can read `.env`, your S3 key and the SSO client secret.

On S3, back up the whole bucket too. Don't let a lifecycle rule delete current files there, because Flare would still list them.

This reads a dump to the end and prints nothing if it's complete:

```sh
docker compose exec -T db pg_restore -f /dev/null < backups/DATE.dump
```

::: warning `docker compose down -v` deletes everything
The `-v` is what deletes the database and every upload. Without it, the command is harmless.
:::

## Upgrade Flare

An update changes the database but not the stored files. To go back, you need a dump from right before it and the version you had, so write down the one in **Settings → General**. You can skip versions, but look up [what yours needs](#from-your-version) first. If you've [pinned a version](./docker#pin-a-version), write the new one in `.env`.

```sh
mkdir -p -m 700 backups
docker compose pull flare
docker compose stop -t 60 flare
docker compose exec -T db pg_dump -U flare -d flare -Fc > "backups/before-update-$(date +%F-%H%M).dump" &&
  docker compose up -d flare &&
  docker compose logs -f flare
```

Running uploads and downloads get a minute to finish, and Flare only starts again if the dump worked. With the file from Flare's repository, `pull` gets nothing, because it builds Flare itself. Run `git pull && docker compose build app` instead.

If the log says `Failed to run migrations`, nothing is lost, but Flare won't start until you [fix the cause](./troubleshooting#failed-to-run-migrations-p3018-p3009) or [go back](#rollback). Otherwise, sign in and upload a file to be sure, because `/api/health` says `ok` even when the database is down.

## From your version

Follow the row of the version you have and every row above it. If you use your own image, scripts, custom CSS or CDN rules, read the full notes behind the links too.

If your `docker-compose.yml` has `5432:5432` in it, the database is open to the network with a password that's public in Flare's repository. Whatever version you have, [switch to the current file](https://flintsh.github.io/Flare/versions/v3.0.1/hosting/docker.html#upgrade-from-the-earlier-repository-compose-file). You keep your data. If the port could be reached from outside, somebody may have read or changed everything, so go through **Users** and **Roles**, and replace your S3 key and SSO client secret too.

| You have                                                                                                           | What to do                                                                                                                                                                                                                                                                            |
| ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [3.2.2](https://flintsh.github.io/Flare/versions/v3.3.0/hosting/maintenance.html#upgrading-from-3-2-2-to-3-3-0)    | See the [points below](#upgrading-from-3-2-2-to-3-3-0).                                                                                                                                                                                                                               |
| [3.2.1](https://flintsh.github.io/Flare/versions/v3.3.0/hosting/maintenance.html#upgrading-from-3-2-1-to-3-2-2)    | If your own start command has options for Bun, such as `--smol`, move them to `BUN_OPTIONS`, or Flare won't start.                                                                                                                                                                    |
| [3.2.0](https://flintsh.github.io/Flare/versions/v3.3.0/hosting/maintenance.html#upgrading-from-3-2-0-to-3-2-1)    | Remove a `command:` or Railway start command that runs `pnpm`, `next` or `npx`, because the image no longer has them.                                                                                                                                                                 |
| [3.1](https://flintsh.github.io/Flare/versions/v3.3.0/hosting/maintenance.html#upgrading-from-3-1-to-3-2)          | On a server without internet access, [add the model](./configuration#models-without-internet-access) that reads text in images.                                                                                                                                                       |
| [3.0.1](https://flintsh.github.io/Flare/versions/v3.1.0/hosting/maintenance.html#upgrading-from-3-0-1-to-3-1)      | If your S3 settings are incomplete, uploads and downloads stop until you complete them. Flare had put the files on the local disk, so [copy them to the bucket](./storage#changing-backend-or-bucket) afterwards.                                                                     |
| [3.0](https://flintsh.github.io/Flare/versions/v3.0.1/hosting/maintenance.html#upgrading-from-3-0-to-3-0-1)        | Empty your CDN's cache for `/api/files/` after the update, because protected videos may be in it. On S3, if you don't trust everybody who could upload, also look for `..` in the [audit log](../admin/audit). If an upload has that in its name, the notes say which keys to change. |
| [2.1 or older](https://flintsh.github.io/Flare/versions/v3.0.0/hosting/maintenance.html#upgrading-from-2-1-to-3-0) | Stop every old container first. Everyone has to sign in again and start unfinished uploads over.                                                                                                                                                                                      |

### Upgrading from 3.2.2 to 3.3.0

- On S3, the key now needs [`s3:ListMultipartUploadParts`](./storage#s3-r2-and-minio), otherwise large uploads fail at the very end.
- If you've ever moved your files to another storage, do [step 6 of the move](./storage#changing-backend-or-bucket), otherwise deleted files are left behind there.
- If your upload limit or quota has a decimal point, like 1.2 MB, Flare up to 3.2.2 could cut a file off there and report it as saved. Look for files that are exactly as large as the limit or filled up somebody's quota, delete them and upload the originals again.
- If two accounts have email addresses that differ only in capitalization, change one. Until then, both have to type theirs exactly as saved and can't reset their password.
- Flare won't start if your own image replaces `/usr/local/bin/bun`. Put another Bun at `/opt/bun`.
- With thousands of images, [add the search index](#text-search-index) yourself afterwards.

## Rollback

To go from 3.3.0 back to 3.2.2 or 3.2.1, write `FLARE_IMAGE=flintsh/flare:3.2.2` in `.env` and run `docker compose up -d flare`. Nothing is lost, but you can't connect new agents until you update again. If your Compose file doesn't use `FLARE_IMAGE`, change its `image:` line instead, or with the file from Flare's repository, run `git checkout v3.2.2 && docker compose build app`.

Versions before 3.2.1 can't read passwords that newer ones have saved, and after `Failed to run migrations`, every older version stops at the same error. In both cases you also need the dump from before the update, and you lose what people did since. Write the old version in `.env` and run this:

```sh
docker compose stop flare
docker compose exec -T db psql -U flare -d postgres \
  -c "ALTER DATABASE flare RENAME TO flare_$(date +%Y%m%d_%H%M)" < /dev/null
docker compose exec -T db pg_restore -U flare -d postgres --create --clean --if-exists \
  --no-owner --no-acl --exit-on-error < backups/before-update-DATE.dump &&
  docker compose up -d flare
```

Flare only starts if that worked. The newer database is still there under a name with today's date, such as `flare_20261228_1015`. `docker compose exec db psql -U flare -l` lists it, and `docker compose exec db dropdb -U flare NAME` deletes it.

Files uploaded since the dump are now [orphaned objects](../admin/#before-you-delete-anything), so don't delete those if somebody still needs them.

## Restore

Copy `backups` into an empty folder on the new server and run this before Flare has ever started there:

```sh
cp backups/compose.yaml backups/.env .
docker compose up -d --wait db
docker compose exec -T db pg_restore -U flare -d flare --no-owner --no-acl --exit-on-error < backups/DATE.dump
```

If there was no error, copy the files and start Flare. With your own folder, run `sudo cp -a backups/uploads/. uploads/` instead of the first two commands.

```sh
docker compose create flare
docker run --rm \
  --mount type=volume,src=flare_uploads,dst=/to \
  --mount "type=bind,src=$PWD/backups/uploads,dst=/from,readonly" \
  alpine:3.22 cp -a /from/. /to/
docker compose up -d flare
```

Then point your proxy and your domain at the new server.

On a server where Flare already runs, restore the dump as under [Rollback](#rollback) instead, run the second block and then `docker compose restart flare`, so that the files belong to Flare again.

An old dump brings back old access, so files made private since are public again, and old passwords, revoked sessions, deleted API tokens, used recovery codes and removed passkeys, agents and invites work again. Authenticators that people have turned off since are on again too and [can lock them out](../guide/account#you-forgot-your-password-or-lost-your-codes). Expiration dates you've removed are back too, so files can disappear. If you've shut somebody out since the dump, [do it again](../admin/roles#take-access-back).

To try a backup on the same machine, copy `backups` into another folder and change its `compose.yaml` and `.env` first:

- `name: flare-test`, otherwise the commands work on your real Flare
- the port `127.0.0.1:3001:3000` and `NEXTAUTH_URL=http://localhost:3001`
- `FLARE_EMAIL_ENABLED: 'false'` under `environment:`, so that mail waiting in the dump isn't sent
- another uploads folder if you mounted your own by its full path, otherwise the copy deletes your real files

The second block then needs `flare-test_uploads`. Before you run it, take the S3 key out of the copy and stop webhooks that are waiting:

```sh
docker compose exec -T db psql -U flare -d flare \
  -c "UPDATE \"Config\" SET value = jsonb_set(value, '{settings,general,storage,s3,secretAccessKey}', '\"\"') WHERE key = 'flare_config'" \
  -c 'UPDATE "Webhook" SET enabled = false'
```

::: warning With the key, a test copy deletes from your real S3 bucket
Files that are deleted or expire in the copy are gone from the bucket too. Without the key, the copy can't open any files.
:::

Passkeys don't work in the copy, so sign in with a password or a recovery code.

## PostgreSQL upgrades

Leave the database on the major version you have, such as `postgres:16-alpine`, because no other one can open its volume. To move up, stop Flare and make a dump. In `compose.yaml`, change the image and, in both places, the name of the database's volume. Then run the first block under [Restore](#restore) without its `cp` line, and start Flare. From `postgres:18` on, mount the volume at `/var/lib/postgresql`.

## Text search index

Two indexes make searching faster. The update to 3.3.0 leaves them out if you have more than about 5,000 images with text in them, or 30,000 files without, because uploads would have to wait. In that case, run this once:

```sh
docker compose exec db psql -U flare -d flare \
  -c 'CREATE EXTENSION IF NOT EXISTS pg_trgm' \
  -c 'DROP INDEX CONCURRENTLY IF EXISTS "File_name_trgm_idx"' \
  -c 'DROP INDEX CONCURRENTLY IF EXISTS "File_ocrText_trgm_idx"' \
  -c 'CREATE INDEX CONCURRENTLY "File_name_trgm_idx" ON "File" USING gin (lower("name") gin_trgm_ops)' \
  -c 'CREATE INDEX CONCURRENTLY "File_ocrText_trgm_idx" ON "File" USING gin (lower("ocrText") gin_trgm_ops)' \
  -c 'ANALYZE "File"'
```

This time uploads don't wait, and you can repeat the command if it gets interrupted.

## Encryption keys

`NEXTAUTH_SECRET` protects sign-ins and authenticators. The SMTP password and webhook secrets use `FLARE_EMAIL_ENCRYPTION_KEY`, or `NEXTAUTH_SECRET` if you haven't set that. A restored Flare can't read any of this without the same keys.

Before you change the key that the SMTP password uses, or add `FLARE_EMAIL_ENCRYPTION_KEY`, turn off **Enable email** in **Settings → Email**, otherwise [nobody can sign in](../admin/email#if-nobody-can-sign-in). Afterwards, enter the SMTP password again and have everyone give their webhooks [a new secret](../api/webhooks#replace-the-secret).

A new `NEXTAUTH_SECRET` also signs everyone out. Have them turn off their authenticator first and set it up again afterwards, otherwise its codes no longer work. Keep the old key until they're all back in.

If the old `NEXTAUTH_SECRET` is lost and Flare sends email, [turn that off first](../admin/email#if-nobody-can-sign-in). People with an authenticator then get in with a passkey or [a recovery code](../guide/account#you-lost-your-phone), and can set it up again. If it leaked, have everyone delete their API tokens and agents too, because a new key doesn't stop those.
