---
title: Backups and upgrades
description: Back up, update, roll back and restore Flare.
---

# Backups and upgrades

When a disk dies, you can [get Flare back](#restore) with a dump of the database, the uploaded files, `compose.yaml` and `.env`.

Run the commands on this page in the folder with `compose.yaml`. They use the names from [Deploy with Docker](./docker#_1-start-flare). If you have a different Compose file, put in its names:

| In the commands           | From Flare's repository                       | From Flare's README up to 2.0 |
| ------------------------- | --------------------------------------------- | ----------------------------- |
| services `flare` and `db` | `app` and `postgres`                          | `flare` and `db`              |
| database user `flare`     | `flare`                                       | `flareuser`                   |
| database `flare`          | `flare`                                       | `flaredb`                     |
| volume `flare_uploads`    | `FOLDER_uploads`                              | the folder `./uploads`        |
| `compose.yaml` and `.env` | `docker-compose.yml`, since 3.0.1 also `.env` | only `docker-compose.yml`     |

With [your own PostgreSQL](./docker#use-your-own-database-folder-or-user), run `pg_dump`, `pg_restore` and `psql` without `docker compose exec -T db`, and add its host with `-h`. Save the password in [`~/.pgpass`](https://www.postgresql.org/docs/current/libpq-pgpass.html), or the backup at night fails without telling you.

## Make a backup

First look up your uploads volume with `docker volume ls`. If it isn't called `flare_uploads`, write its name after `src=`. A wrong name doesn't give you an error: Docker creates an empty volume, and you back up nothing.

If your Compose file mounts a folder like `./uploads` instead, write `type=bind,src=$PWD/uploads` in place of `type=volume,src=flare_uploads`.

Flare can stay up while you run this:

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

Files that are deleted or expire in the meantime can be missing from the copy. After a restore, Flare still lists them but can't open them. If you don't want that, run `docker compose stop flare` before the block and `docker compose start flare` after it.

So far, the backup is on the same server. Copy `backups` to another machine and guard it like a password: your `.env`, your S3 key and the SSO client secret are in it.

Also copy other files that `compose.yaml` mounts, such as the one for `FLARE_EMAIL_ENCRYPTION_KEY_FILE`. On S3, back up the whole bucket after this, and don't let a lifecycle rule delete files that Flare still lists.

To run the block every night, save it as `backup.sh` in the same folder and add this line with `crontab -e` (with your folder's path):

```text
0 3 * * * cd /srv/flare && sh backup.sh
```

Old dumps, and files people have deleted, stay in `backups` until you delete them.

If this command prints nothing, the dump is complete:

```sh
docker compose exec -T db pg_restore -f /dev/null < backups/DATE.dump
```

## Upgrade Flare

1. Look up [what your version needs](#from-your-version). You can go straight to the newest version.
2. Write down the version in **Settings → General**, in case you have to [go back](#rollback).
3. If you've [pinned a version](./docker#pin-a-version), write the new one in `.env`.
4. If your server builds Flare from the repository's `docker-compose.yml`, replace the `pull` line below with `git pull && docker compose build app`.

Then run this:

```sh
mkdir -p -m 700 backups
docker compose pull flare
docker compose stop -t 60 flare
docker compose exec -T db pg_dump -U flare -d flare -Fc > "backups/before-update-$(date +%F-%H%M).dump" &&
  docker compose up -d flare &&
  docker compose logs -f flare
```

Once you can sign in again, upload a file to be sure (`/api/health` says `ok` even when the database is down).

If the dump fails, the update stops there, and `docker compose start flare` brings back the version you had. If the log says `Failed to run migrations`, nothing is lost, but Flare won't start until you [fix the cause](./troubleshooting#failed-to-run-migrations-p3018-p3009) or [go back](#rollback).

## What your version needs {#from-your-version}

Do what the row with your version says, and every row above it. If you use your own image, scripts, custom CSS or CDN rules, also read the full notes behind the links.

If you still use a `docker-compose.yml` or `.env` from before 3.0.1, look for two things in it:

- `5432:5432` opens your database to the network, with a password that's public in Flare's repository. [Switch to the current file](https://flintsh.github.io/Flare/versions/v3.0.1/hosting/docker.html#upgrade-from-the-earlier-repository-compose-file). You keep your data.
- `your-secret-key-here`, `your-secure-secret-key` or `securestuffhere` as `NEXTAUTH_SECRET` is public too. Up to 2.1, it gets anyone into any account. [Replace it](#encryption-keys) with the output of `openssl rand -hex 32`. Everyone has to sign in again.

If strangers could get in through one of these, they may have read or changed everything. After the update, go through **Users**, **Roles** and **Settings**, replace your S3 key, SSO client secret and SMTP password, and have everyone [follow these steps](../guide/account#a-stolen-device-or-a-sign-in-you-don-t-know).

| You have                                                                                                           | What to do                                                                                                                                                                                                                                                                        |
| ------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 3.3.0                                                                                                              | Flare now takes the GPS location out of new photos and videos. Anyone who needs it, for example for a map, has to [turn that off](../guide/uploading#where-a-photo-was-taken) for their account.                                                                                  |
| [3.2.2](https://flintsh.github.io/Flare/versions/v3.3.0/hosting/maintenance.html#upgrading-from-3-2-2-to-3-3-0)    | See [the next table](#upgrading-from-3-2-2-to-3-3-0).                                                                                                                                                                                                                             |
| [3.2.1](https://flintsh.github.io/Flare/versions/v3.3.0/hosting/maintenance.html#upgrading-from-3-2-1-to-3-2-2)    | If your own start command has options for Bun, such as `--smol`, move them to `BUN_OPTIONS`, or Flare won't start.                                                                                                                                                                |
| [3.2.0](https://flintsh.github.io/Flare/versions/v3.3.0/hosting/maintenance.html#upgrading-from-3-2-0-to-3-2-1)    | The image no longer has `pnpm`, `next` or `npx`. Remove a `command:` or Railway start command that runs one of them.                                                                                                                                                              |
| [3.1](https://flintsh.github.io/Flare/versions/v3.3.0/hosting/maintenance.html#upgrading-from-3-1-to-3-2)          | On a server without internet access, [add the model](./configuration#models-without-internet-access) that reads text in images.                                                                                                                                                   |
| [3.0.1](https://flintsh.github.io/Flare/versions/v3.1.0/hosting/maintenance.html#upgrading-from-3-0-1-to-3-1)      | If your S3 settings are incomplete, uploads and downloads stop until you complete them. Up to now, Flare has put the files on the local disk instead, so [copy them to the bucket](./storage#changing-backend-or-bucket) afterwards.                                              |
| [3.0](https://flintsh.github.io/Flare/versions/v3.0.1/hosting/maintenance.html#upgrading-from-3-0-to-3-0-1)        | After the update, empty your CDN's cache for `/api/files/` (it may contain protected videos). On S3, if you don't trust everybody who could upload, also look for `..` in the [audit log](../admin/audit). If an upload has that in its name, the notes say which keys to change. |
| [2.1 or older](https://flintsh.github.io/Flare/versions/v3.0.0/hosting/maintenance.html#upgrading-from-2-1-to-3-0) | Stop every old container first. Everyone has to sign in again and start unfinished uploads over.                                                                                                                                                                                  |

### Upgrading from 3.2.2 to 3.3.0

Do the first two before the update and the rest right after it.

| You have                                                         | What to do                                                                                                                                                                                                                              |
| ---------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Files on S3                                                      | Give Flare's key the permission [`s3:ListMultipartUploadParts`](./storage#s3-r2-and-minio). Without it, large uploads fail at the end.                                                                                                  |
| Your own image with another Bun at `/usr/local/bin/bun`          | Put it at `/opt/bun` instead, or Flare won't start.                                                                                                                                                                                     |
| An upload limit or quota with a decimal point, like 1.2 MB       | Up to 3.2.2, Flare could cut a file off there and report it as saved. Look for files that are exactly as large as the limit or filled up somebody's quota. Raise the limit or quota, delete those files and upload the originals again. |
| Files you once moved to another storage                          | Do [step 6 of the move](./storage#changing-backend-or-bucket). Until then, deleted files are left behind in the new storage.                                                                                                            |
| Two accounts whose email addresses differ only in capitalization | Change one. Until then, both have to type theirs exactly as saved and can't reset their password.                                                                                                                                       |
| Thousands of images                                              | [Add the search index](#text-search-index) yourself.                                                                                                                                                                                    |

## Rollback

You can go from 3.3.0 back to 3.2.2 or 3.2.1 without losing anything, but you can't connect new agents until you update again. Write `FLARE_IMAGE=flintsh/flare:3.2.2` in `.env` and run `docker compose up -d flare`.

If your Compose file doesn't use `FLARE_IMAGE`, change its `image:` line instead. If you use the repository's `docker-compose.yml`, run `git checkout v3.2.2 && docker compose build app` first.

In two cases you also need the dump from before the update, and you lose what people did since:

- You want a version before 3.2.1, which can't read passwords that newer ones have saved.
- The log said `Failed to run migrations`. Every older version stops at the same error.

Write the old version in `.env` and run the block below.

With your own PostgreSQL, don't run it: if Flare's user can't create databases, the block deletes `flare` and stops. Stop Flare, rename `flare` and create an empty one for Flare's user instead. Then run the `pg_restore` line under [Restore](#restore) with this dump and `docker compose up -d flare`.

```sh
docker compose stop flare
docker compose exec -T db psql -U flare -d postgres \
  -c "ALTER DATABASE flare RENAME TO flare_$(date +%Y%m%d_%H%M)" < /dev/null
docker compose exec -T db pg_restore -U flare -d postgres --create --clean --if-exists \
  --no-owner --no-acl --exit-on-error < backups/before-update-DATE.dump &&
  docker compose up -d flare
```

Flare only starts if that worked. The newer database is still there under a name with today's date, such as `flare_20261228_1015`. `docker compose exec db psql -U flare -l` lists it, and `docker compose exec db dropdb -U flare NAME` deletes it.

Files uploaded since the dump will show up as [orphaned objects](../admin/#before-you-delete-anything). Don't delete those if somebody still needs them.

## Restore

Copy `backups` into an empty folder on the new server (or into a new checkout, if you use the repository's `docker-compose.yml`) and run this there, before Flare has ever started on it:

```sh
cp backups/compose.yaml backups/.env .
docker compose up -d --wait db
docker compose exec -T db pg_restore -U flare -d flare --no-owner --no-acl --exit-on-error < backups/DATE.dump
```

If there was no error, copy the files and start Flare. Your uploads volume goes after `src=` again. If your Compose file mounts a folder, run `sudo cp -a backups/uploads/. uploads/` instead of `docker compose create` and `docker run`.

```sh
docker compose create flare
docker run --rm \
  --mount type=volume,src=flare_uploads,dst=/to \
  --mount "type=bind,src=$PWD/backups/uploads,dst=/from,readonly" \
  alpine:3.22 cp -a /from/. /to/
docker compose up -d flare
```

If you [run Flare without root](./docker#use-your-own-database-folder-or-user), also [make user 1001 the owner](./storage#local-storage) of the files.

If you've already started Flare on that server, first copy `NEXTAUTH_SECRET` from `backups/.env` (not `POSTGRES_PASSWORD`) and any `FLARE_EMAIL_ENCRYPTION_KEY` from `backups/compose.yaml`, or you might not get in. Then restore the dump with the block under [Rollback](#rollback), run the second block here and `docker compose restart flare`. Without the restart, uploads fail.

An old dump undoes what people have changed since. Files they deleted are back, the ones they made private are public again, and if they'd removed an expiration date, the file may be deleted after all.

Old passwords, sessions, tokens, passkeys and invites work again too, so if you've shut somebody out since, [do it again](../admin/roles#take-access-back). And anyone who has turned off their authenticator or the passkey requirement gets it back, which [can lock them out](../guide/account#you-forgot-your-password-or-lost-your-codes).

### Try a backup

On the same machine, copy `backups` into another folder (or another checkout) and edit `backups/compose.yaml` and `backups/.env` there:

- Write `name: flare-test`, or the commands change your real Flare.
- Change the port to `127.0.0.1:3001:3000` and `NEXTAUTH_URL` to `http://localhost:3001`.
- Set `FLARE_EMAIL_ENABLED: 'false'` under `environment:`, so that mail waiting in the dump isn't sent.
- With your own PostgreSQL, create an empty database for the copy. Put its name in `DATABASE_URL` and after `-d` in the commands, or they change your real Flare.
- If you mounted the uploads or the database by a full path, choose another folder. Otherwise the copy deletes your real files or damages your real database.

Then run the first block from above. Before the second one, take the S3 key out of the copy and stop webhooks that are waiting:

```sh
docker compose exec -T db psql -U flare -d flare \
  -c "UPDATE \"Config\" SET value = jsonb_set(value, '{settings,general,storage,s3,secretAccessKey}', '\"\"') WHERE key = 'flare_config'" \
  -c 'UPDATE "Webhook" SET enabled = false'
```

::: warning With the key, a test copy deletes from your real S3 bucket
That happens by itself when a file expires. Without the key, the copy can't open any files.
:::

In the second block, write `flare-test_uploads` after `src=`. Passkeys don't work in the copy, so sign in with a password or a recovery code.

## PostgreSQL upgrades

Leave the database on the major version you have, such as `postgres:16-alpine`. No other version can open its volume. To move up, you need a dump:

1. Stop Flare and [make a dump](#make-a-backup).
2. In `compose.yaml`, change the image and, in both places, the name of the database's volume. From `postgres:18` on, mount the volume at `/var/lib/postgresql`.
3. Run the first block under [Restore](#restore) without its `cp` line.
4. Start Flare.

## Text search index

If you have more than about 5,000 images with text in them, or 30,000 files without text, the update to 3.3.0 leaves out two indexes that make searching faster. To add them, run this once (uploads go on in the meantime):

```sh
docker compose exec db psql -U flare -d flare \
  -c 'CREATE EXTENSION IF NOT EXISTS pg_trgm' \
  -c 'DROP INDEX CONCURRENTLY IF EXISTS "File_name_trgm_idx"' \
  -c 'DROP INDEX CONCURRENTLY IF EXISTS "File_ocrText_trgm_idx"' \
  -c 'CREATE INDEX CONCURRENTLY "File_name_trgm_idx" ON "File" USING gin (lower("name") gin_trgm_ops)' \
  -c 'CREATE INDEX CONCURRENTLY "File_ocrText_trgm_idx" ON "File" USING gin (lower("ocrText") gin_trgm_ops)' \
  -c 'ANALYZE "File"'
```

You can repeat the command if it gets interrupted.

## Encryption keys

`NEXTAUTH_SECRET` protects sign-ins and authenticators, and `FLARE_EMAIL_ENCRYPTION_KEY` protects the SMTP password and webhook secrets. If you've never set the second one, `NEXTAUTH_SECRET` does both jobs. A restored Flare can't read any of this without the keys from the time of the dump.

Before you change one, save the old one outside `backups`, or the next backup overwrites it. Keep it until everyone is back in and you have no dumps from before the change.

A new key only counts after `docker compose up -d flare` (a restart keeps the old one). `FLARE_EMAIL_ENCRYPTION_KEY` has to be [under `environment:`](./configuration) in `compose.yaml`, not only in `.env`.

If you change a `NEXTAUTH_SECRET` that does both jobs, follow both rows:

| You change                                  | Before that                                                                                                       | After that                                                                                                                                  |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `NEXTAUTH_SECRET`                           | Have everyone turn off their authenticator. Its codes won't work with the new key.                                | Everyone signs in again and sets up their authenticator.                                                                                    |
| `FLARE_EMAIL_ENCRYPTION_KEY`, or you add it | Turn off **Enable email** in **Settings → Email**, or [nobody can sign in](../admin/email#if-nobody-can-sign-in). | Enter the SMTP password again and turn email back on. Have everyone give their webhooks [a new secret](../api/webhooks#replace-the-secret). |

If you've lost the old `NEXTAUTH_SECRET` and Flare sends email, [turn that off first](../admin/email#if-nobody-can-sign-in). People with an authenticator can then get in with a passkey or [a recovery code](../guide/account#you-lost-your-phone) and set it up again.

If `NEXTAUTH_SECRET` leaked with a backup, or while you had 2.1 or older, a new one isn't enough: API tokens, agents and [old upload tokens](../guide/screenshot-tools) go on working. Go through **Users**, **Roles** and **Settings**, replace your S3 key, SSO client secret and SMTP password, and have everyone [follow these steps](../guide/account#a-stolen-device-or-a-sign-in-you-don-t-know). With your own PostgreSQL, also change its password.
