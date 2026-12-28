---
description: Back up, restore, upgrade, monitor, and move a Flare instance while keeping database records, files, and encryption keys together.
---

# Backups, upgrades, and maintenance

A recoverable Flare instance needs its **PostgreSQL database, file bytes, deployment configuration, and encryption secrets**. The database stores settings as well as accounts, file records, and durable background jobs, including pending account storage cleanup. Exporting an appearance pack or a user's data is useful, but is not an instance backup.

The commands below match the [Docker Compose guide](/hosting/docker): project name `flare`, services `db` and `flare`, and volumes `flare_postgres_data` and `flare_uploads`.

## Make a consistent local backup

For a straightforward backup, stop the application so uploads, deletions, and background jobs cannot change files while you capture the database. PostgreSQL remains running for `pg_dump`.

```sh
umask 077
mkdir -p backups
backup_stamp=$(date -u +%Y%m%dT%H%M%SZ)
mkdir "backups/$backup_stamp"
docker compose stop flare
docker compose exec -T db pg_dump -U flare -d flare -Fc > "backups/$backup_stamp/database.dump"
docker run --rm \
  --mount type=volume,src=flare_uploads,dst=/source,readonly \
  --mount "type=bind,src=$PWD/backups/$backup_stamp,dst=/backup" \
  alpine:3.22 tar -czf /backup/uploads.tar.gz -C /source .
cp compose.yaml .env "backups/$backup_stamp/"
docker compose start flare
```

Check each command succeeds before continuing. If the dump or archive fails, resolve the error and redo the backup; do not mark that backup as usable. For a bind mount, archive the actual uploads directory instead. Preserve mounted secret files too, using your secret manager's backup process.

The PostgreSQL custom format supports `pg_restore` and includes the schema and data. It does not back up cluster-level roles; this example recreates the `flare` role through Compose. [PostgreSQL's dump documentation](https://www.postgresql.org/docs/16/backup-dump.html).

Record the current image identity:

```sh
docker inspect "$(docker compose ps -q flare)" --format '{{.Config.Image}} {{.Image}}'
```

Save that output with the backup. Store an encrypted copy off the machine, retain more than one restore point, and periodically restore one. A backup on the same failing disk does not help after disk loss.

::: tip Secrets have their own recovery path
The copied `.env` can contain database and encryption secrets. Protect it accordingly. Keep a securely stored recoverable copy of secrets separately from database archives as well, so losing one storage location does not destroy both.
:::

## S3 backups

Stop the app for the database dump and a coordinated bucket snapshot/copy, or use a tested provider-specific point-in-time process. Preserve the bucket's object keys and relevant object metadata. Versioning helps recover overwritten or deleted objects, but is not automatically an independent backup and does not capture your PostgreSQL data.

Include avatars and favicon, not only files visible in the library. A database restore references the keys that existed at that restore point. If a bucket lifecycle rule deletes objects sooner than Flare expects, the database can retain records whose bytes no longer exist.

Before starting a restored instance, consider queued email, webhooks, expiry jobs, and account storage cleanup. Restoring a database restores pending work too. A test restore should have email disabled and network egress restricted from real webhook recipients and production object storage. Account cleanup jobs retain the original storage target; changing the restored instance's active provider alone does not disable them. Isolate both its upload volume and storage credentials/network before starting the app so a restore drill cannot delete production objects.

## Restore into a separate environment

Practice on a new deployment directory with a new Compose project name and isolated storage. The example below assumes its project name is `flare-restore`, the services still use `db`/`flare`, and `BACKUP_DIR` points to a complete backup.

1. Copy the backed-up Compose configuration and `.env` into the new directory. Set `name: flare-restore`, use another host port such as `127.0.0.1:3001:3000`, and set `NEXTAUTH_URL=http://localhost:3001` for a local test.
2. Keep the original encryption key. Add `FLARE_EMAIL_ENABLED: "false"` to the app environment for a drill. Block real webhook delivery and production object-storage access with the test environment's network policy before starting the app.
3. Start only the new database, then restore the dump and uploads:

```sh
docker compose up -d db
docker compose exec -T db pg_isready -U flare -d flare
docker compose exec -T db pg_restore \
  -U flare -d flare --no-owner --no-acl --exit-on-error < "$BACKUP_DIR/database.dump"
docker compose create flare
docker run --rm \
  --mount type=volume,src=flare-restore_uploads,dst=/restore \
  --mount "type=bind,src=$BACKUP_DIR,dst=/backup,readonly" \
  alpine:3.22 tar -xzf /backup/uploads.tar.gz -C /restore
docker compose up -d flare
```

Use an absolute `BACKUP_DIR`; wait until `pg_isready` succeeds before restoring. Restore into a **new, empty database and uploads volume**. `docker compose create flare` creates the stopped application container and its correctly labeled volume without starting background jobs. These commands deliberately do not drop or overwrite an existing instance.

For an S3 restore, use a separate restored bucket. The restored database contains both the original bucket configuration and any pending cleanup targets, so prevent production bucket access before starting the app. Update the copied instance's storage settings before testing files. Cleanup jobs pinned to the old bucket remain pending when its identity no longer matches; they are not redirected to the restored bucket. A controlled local restore can instead restore matching object keys into its isolated uploads directory and change the copied configuration to local storage. S3 cleanup can still run when saved S3 settings match a job, even with local storage active, so retain the network restriction throughout the drill.

Verify sign-in, Settings, several file types, a private file, a password-protected file, folders, short links, avatars, and a new upload/delete cycle. Confirm the app can decrypt its secrets without printing them. A health-check response alone is not a restore test.

After a restore or storage migration, open **Settings → Maintenance** ([Maintenance and instance health](/admin/maintenance)) to verify PostgreSQL, run a live storage write/read/delete probe, inspect blocked storage cleanup jobs pinned to an older target, and run a dry-run **Scan storage** check. If the scan suspects an older database backup, you must type the exact count before deleting orphaned objects. If it suspects an unmounted volume or the wrong bucket, it blocks both orphan deletion and missing-record removal. These checks use the number, age and size of unmatched objects and can miss a mismatch. Verify the backup dates, volume and bucket before deleting anything.

### What an older backup brings back

A restored database holds the sign-in state of the moment it was backed up:

- **Sessions and agents.** A session revoked after the backup works again while its cookie is valid. Revoke affected accounts under **Users → Revoke sessions**, which also disconnects their agents.
- **Recovery codes and passkeys.** Used codes, removed passkeys, and an earlier passkey requirement come back. Review the credentials changed since the backup.
- **Invites.** Links that were revoked or used up since work again. Revoke the ones you no longer want in **Users → Invites**.
- **Audit log.** Events recorded after the backup are lost unless you keep them elsewhere.

Passkeys registered at the production hostname can't sign in to a copy at `localhost`. For the drill, use an account without a passkey requirement or one of its passkey recovery codes, and don't turn second factors off in production to make it easier.

## Upgrade Flare

1. Read the chosen release's notes and identify any migration instructions.
2. Record the current image, deployment files, and secrets.
3. Take a consistent database-and-files backup and verify it exists.
4. Change `FLARE_IMAGE` to the chosen version or digest in `.env`.
5. Pull and recreate the app:

```sh
docker compose pull flare
docker compose up -d flare
docker compose logs --tail=150 flare
docker compose ps
```

The official image runs database migrations on startup. It does not require you to manually run `prisma db push`. If a migration fails, the container stops before starting Flare, and `docker compose logs` shows the migration's error followed by `Failed to run migrations`. Earlier images retried a failed migration 30 times, hid its error and reported `Could not connect to database after 30 attempts`. Keep that log and your backup, and follow [The container never becomes healthy](./troubleshooting#the-container-never-becomes-healthy). Settings you saved keep their values; settings sections added by a newer release, such as email, single sign-on, invite limits, and appearance, start with their defaults. Existing email functionality remains disabled on upgrade unless you enable it. Settings → General shows release information and update availability; it does not install the update for you.

Browser tabs left open during the update keep the version they loaded. The first page such a tab opens that it hadn't shown yet loads from the new version in a full page load, once; an upload still running or an unsaved paste makes the browser ask before leaving. If that page still can't load, the tab shows **Couldn’t load this page**, and **Try again** loads it from the server again. People don't need to reload their tabs by hand.

Test sign-in, upload, download, and any integrations you depend on after the update. Avoid unattended movement to `rolling` on an instance whose downtime or data loss would be costly.

### Upgrading from 3.2.2 to 3.3.0

Flare 3.3.0 finishes large uploads, deletes files, and opens the library sooner, and needs less memory. No setting has to change, and people and agents stay signed in. Startup applies five small database migrations: one deletes revoked API tokens, which already opened nothing, and gives a token whose upload profile is gone private upload settings of its own; two drop the unused `EventHandler` table and an unused column of `OAuthCode`; one adds an empty `Thumbnail` table; one adds the [text search index](#text-search-index) to a small library, which can make the first start take a few seconds longer.

Use the normal upgrade steps above, then work through the items that apply to your installation.

- **Every installation.** An update now downloads about 56 MB when only Flare changed, where it was about 5 MB. Flare's server is part of Bun's file, already compiled, so that part of the image is new in every release. In return Flare starts in about half the time.
- **Image thumbnails are saved in the database**, so they survive restarts and updates. They take about 40 KB per picture that somebody has looked at, or 420 MB for 10,000 pictures, in the database and in its backups, and don't count against quotas. A thumbnail is deleted with its file. `DELETE FROM "Thumbnail";` is safe at any time: Flare makes them again as pictures are shown.
- **PostgreSQL connections.** Each Flare process opens up to 2 more connections. If PostgreSQL's `max_connections` was a tight fit, raise it or lower `connection_limit`; see [database connections](./configuration#database-connections).
- **Email addresses are unique in any capitalization**, now also while account email is off, and people can sign in with any capitalization. Existing accounts stay as they are. A first SSO sign-in whose address differs only in capitalization from an existing account's is refused instead of creating a second one. If two of yours differ only in capitalization, [each keeps signing in with its exact address](/admin/users#create-an-account).
- **S3 storage.** Check that Flare's credentials can [list the parts of a multipart upload](./storage#s3-compatible-storage). If the bucket refuses the listing, Flare leaves the parts in place and answers `500`. Grant the permission and retry completion.
- **You moved files between storage providers.** [Reconcile the stored targets](./storage#reconcile-copied-object-metadata) before reopening writes. Individual deletions, including those by moderators and agents, use each file’s recorded target and can retry after a restart.
- **You use Docker Compose.** Your Compose file keeps working. Remove `condition: service_healthy` from Flare's `depends_on`, as in [the current example](./docker), and Flare starts together with its database instead of up to 10 seconds later.
- **You have more than about 5,000 images with text in them.** Startup leaves the text search index out, because building it would take too long. Nothing breaks without it. For faster searches, [add it yourself](#text-search-index) after the upgrade, while Flare runs.
- **You set `FLARE_EMAIL_*` variables.** The SMTP timeout, link lifetimes, hourly limits and delivery timing are [fixed](/admin/email#limits-and-delivery-history) now, and their variables and saved values are ignored. Every other email variable works as before; see [email environment variables](./configuration#email-environment-variables).
- **Your `NEXTAUTH_URL` begins with capital letters, such as `HTTPS://`.** Everybody has to sign in once more.
- **You use a configuration that a screenshot tool downloaded from `/api/profile/…`.** It keeps uploading. The routes that made those files are gone; new ones come from [Integrations](/guide/screenshot-tools).
- **Custom API clients and scripts.** A `copyFormat` upload option in JSON and the `revoke-token` command answer `400`; leave the option out and use `delete-token`. `POST /api/files/{id}/archive/share/entry` takes JSON only. These dashboard routes are gone: `POST /api/settings`, `GET /api/settings/invites`, `/api/auth/registration-status`, `/api/storage/type`, `/api/profile/tips` and `/api/users/{id}/login`.
- **Custom CSS that names `Inter-latin.woff2` or `Inter-other.woff2`, or turns on Inter's optional alternates such as `ss01`.** Point it at a [TTF file](./reverse-proxy) under `/fonts/`.
- **Your own image copies the whole Bun to `/usr/local/bin/bun`**, as this handbook used to suggest for `bun add`. Copy it to `/opt/bun` instead and run `/opt/bun add`. Flare's server is part of `/usr/local/bin/bun` now, and with another file there the container stops with a `Cannot find module` error for a file in `/$bunfs/root/server/`.
- **You build the image or run Flare from the source.** Building needs Docker 25 or later. `bun server/prepare.ts` replaces `bun x prisma migrate deploy`, `scripts/migrate-config.js` and `scripts/hash-file-passwords.js`; see [build or run from source](./docker#build-or-run-from-source).

If you go back to 3.2.2 without restoring the backup from before the upgrade, agents that are connected keep working, but no new one can sign in.

### Upgrading from 3.2.1 to 3.2.2

The official image of Flare 3.2.2 starts empty and holds only what Flare runs. For `linux/amd64` it is about 91 MB to download, where 3.2.1 was 358 MB, and takes about 201 MB of disk instead of 890 MB. On `linux/arm64` it is about 88 MB to download and 184 MB on disk instead of 342 MB and 834 MB. Flare does the same things in it. There is no database migration and no setting to change, and the port, `/app/start.sh`, the user (UID/GID `1001`), and the `/app/uploads` volume are the same.

Use the normal upgrade steps above, then work through the items that apply to your installation.

- **Every installation.** The first update downloads the whole new image. After that, an update downloads only the parts that changed: about 5 MB when only Flare itself did, where earlier images downloaded about 242 MB. Docker 28 and earlier, and Docker 29 on a machine that was upgraded from one of those, also download the parts above a changed one again.
- **Starting.** Flare now prepares the database with a program of its own instead of the Prisma command line, on the same migrations, history table, and lock, so old and new images can take turns on a database. On GitHub's runners, a container with nothing to migrate answered 0.6 seconds after `docker run` instead of 2.9. The log names the same steps as before. A migration that fails still stops the container, and the log now also shows the statement that failed.
- **You run commands in the container.** `sh`, `curl`, `ffmpeg`, `bun`, `node`, and the usual small tools are there, and [what the image contains](./docker#what-the-image-contains) lists their limits. `bun x prisma` answers `migrate status`, `migrate deploy`, `migrate resolve`, and `db execute`; run other Prisma commands in a source checkout. `apt-get`, `openssl`, `ffprobe`, and `perl` are gone, and so are less common tools such as `getent`, `printenv`, `flock`, and `nohup`.
- **You start the container with a command of your own.** `/app/start.sh`, `bun /app/server.js`, `node /app/server.js`, and `bun start` work as before. Put options for Bun into the `BUN_OPTIONS` variable: `bun --smol /app/server.js` stops with an error, and `BUN_OPTIONS=--smol` does the same as before.
- **You wrote your own health check.** One that calls `curl` keeps working. `healthcheck`, the image's own check, also follows a changed `PORT` or `FLARE_LISTEN_HOST`.
- **You build your own image `FROM flintsh/flare`.** Add `COPY --from=debian:trixie-slim / /` before the first `apt-get install`; see [install Debian packages in your own image](./docker#install-debian-packages-in-your-own-image).
- **You run the container as another user**, with `user:` in Compose or `runAsUser` in Kubernetes. That works now when the user can write to `/app/uploads` and `/app/tmp`; the log says so when it can't. Use it too if an image of yours gave `nextjs` another ID with `usermod`: the entrypoint always switches to `1001`.
- **You build the image from the source.** The command is unchanged. The build now compiles ffmpeg and curl, so it takes two to three minutes on four cores.

Rollback needs nothing beyond returning to the older image.

### Upgrading from 3.2.0 to 3.2.1

Flare 3.2.1 runs on Bun and Hono instead of Node.js and Next.js. The browser app is built with Vite, and share pages are rendered on the server without a React bundle. Use the normal backup and upgrade steps above, and keep that backup: going back to 3.2.0 needs it. The official image applies two database migrations. Nobody is signed out, and no environment variable is required. API tokens, upload tokens, screenshot tool configs, and webhook signing secrets keep working.

Work through the items that apply to your installation.

- **Database.** Migration `20261220010000_perf_hot_path_indexes` adds an index on `File` for library pages sorted by size. It is a plain `CREATE INDEX`, so uploads, edits, and deletes wait while it builds; reading files doesn't. With 200,000 files the migration took about 1.2 seconds and held writes for about 0.3 seconds. The steps above stop the old container first, so nothing is left waiting. Migration `20261220000000_serve_s3_avatars` points profile pictures uploaded to S3 at Flare's `/api/avatars/…` address instead of the bucket's URL, so they show from a private bucket; pictures from a sign-in provider are left alone. Source deployments run `bun x prisma migrate deploy` before starting the updated app.
- **Command overrides.** The image has no Node.js, `npx`, `pnpm`, or `next` command. A Compose `command:`, a Railway start command, or a script that runs `pnpm start`, `next start`, `npx prisma`, or `pnpm prisma` fails, because the command no longer exists. Remove the override to use the image's `/app/start.sh`, which applies migrations before it starts Flare. `bun /app/server.js` and `node /app/server.js` still start Flare without migrations; the image's `node` command runs Bun. For Prisma commands in the container, use `bun x prisma`, for example `docker compose exec flare bun x prisma migrate status`.
- **The image.** It is built on `oven/bun:1.5.0-slim` and holds the server bundle (`dist/server/index.mjs`, with `/app/server.js` linked to it), the browser app (`dist/client/`), and only the packages the server loads. `curl`, `openssl`, `ffmpeg`, and `bun` are included, and `bun x prisma` works without network access. The `linux/amd64` image is about 358 MB to download (3.2.0: 506 MB) and takes about 890 MB of disk (3.2.0: 1,558 MB). The user (UID/GID `1001`), port, health check, and `/app/uploads` volume are unchanged. If you build your own image `FROM flintsh/flare`, install extra tools with `apt-get install`; a package that compiles native code during `bun add` needs `python3 make g++` first.
- **PostgreSQL connections.** Each Flare process keeps a second pool of up to 4 connections for file delivery and short links beside Prisma's pool, never more than the database URL's `connection_limit` unless [`FLARE_PG_POOL_MAX`](./configuration#core-environment-variables) is set. Check that PostgreSQL's `max_connections` leaves room for both pools in every process; see [database connections](./configuration#database-connections).
- **Source installs.** Use Bun 1.5 or later instead of Node.js and pnpm; [build or run from source](./docker#build-or-run-from-source) has the commands. Under Bun 1.4, a client that sends a second request on a connection before the first is answered gets no answer to either, and the connection closes. Every `bun` command reads `.env` files from the directory it runs in, including the maintenance scripts, which didn't read them under Node.js. Variables already set in the environment win. Without `NODE_ENV=production` in the environment, Bun reads `.env.development` instead of `.env.production` and `.env.production.local`, which `next start` always read, so set `NODE_ENV=production` for the process or keep those values in `.env`. `bun run build` still checks types first. On a first build that check now peaks at about 4.5 GB of memory (about 2.3 GB under Node.js 24); on a smaller machine, set [`FLARE_SKIP_BUILD_TYPECHECK=1`](./configuration#container-and-framework-variables) and check types elsewhere.
- **Share pages.** Video and audio on share pages play in the browser's own controls instead of Flare's player, so its speed button and keyboard shortcuts are gone there, and images no longer have **Expand** and zoom. Custom CSS aimed at `[data-flare-player]` no longer matches on share pages. Archive previews still use Flare's player.
- **Downloads.** Files on local storage keep their `Content-Length`. On S3, a body over 8 MiB that Flare streams at `/raw` or `/api/files/{path}` arrives in chunks without it, and so does an archive entry over 8 MiB, because Bun sends a stream without its length; browsers show no size or time left for those. Smaller ones are read into memory first, up to 64 MiB of them per process at once, and arrive in chunks too while that is full or when storage takes more than a second. With 64 downloads of 8 MiB at once, that raised a process's peak memory by about 160 MiB. S3 downloads and prepared exports redirect to signed URLs, which carry the length. See [downloads show no size or progress](./troubleshooting#downloads-show-no-size-or-progress).
- **Time limits.** Flare still takes as long as it needs to work on an answer. It now closes a connection whose request headers haven't all arrived after about 10 seconds (3.2.0 waited 60), keeps an idle connection open for 2 minutes between requests (3.2.0: 5 seconds), lets a request body keep arriving past 5 minutes as long as it doesn't stop for 2 minutes (3.2.0 answered `408` at 5 minutes), and disconnects a client that reads nothing of an answer for 2 minutes. See [time limits](./reverse-proxy#time-limits).
- **Stopping the container.** `docker stop`, and the stop before Compose replaces the container, now let the requests in progress finish, and the container exits with status 0. 3.2.0 cut them 2 seconds after the signal, and its container exited with status 143. Docker still kills the container after 10 seconds unless you give it longer, and Flare waits until each download has reached its client or 5 seconds pass without progress; see [stop or replace the container](./docker#stop-or-replace-the-container). The entrypoint now switches to UID `1001` with `setpriv` instead of `su`, so a command override runs as written instead of through bash, and arguments with spaces arrive whole. Wrap one that needs a shell, such as `bun x prisma migrate status && /app/start.sh`, in `sh -c` with `exec` before its last command, so Flare still gets the signal: `sh -c 'bun x prisma migrate status && exec /app/start.sh'`.
- **Sign-in addresses.** `GET /api/auth/signin` and `/api/auth/signin/{provider}` still lead to the sign-in page. `GET /api/auth/signout` answers `404` with `{"error":"Unknown auth action"}` instead of a sign-out confirmation, and `GET /api/auth/error` redirects to `/auth/login`. The answer to a failed password sign-in now points to `/auth/login?error=CredentialsSignin` instead of `/api/auth/error?error=CredentialsSignin`. Link people to `/auth/login` instead; see [browser sign-in actions](/api/endpoint-inventory#browser-sign-in-actions).
- **First account.** Until setup has finished, `POST /api/auth/register` answers `404` with an empty body, invites included, and SSO sign-in creates no account. In 3.2.0, a registration sent before setup created the first account, as an administrator, and setup then refused to run. A script that prepares a new instance should call `POST /api/setup`. Instances that have finished setup see no change.
- **Compression.** Pages are gzipped as in 3.2.0, and JSON answers from 1 KiB to 1 MiB now are too, for clients whose `Accept-Encoding` accepts gzip. HTTP libraries that send that header decode them. A script that sets the header itself, such as `curl -H 'Accept-Encoding: gzip'` without `--compressed`, receives gzip bytes. See [compression](./reverse-proxy#compression).
- **Custom API clients and scripts.** Apart from the sign-in addresses above, endpoints, fields, authentication, and webhook signatures are unchanged. `DELETE` and `PATCH /api/files/{id}` on a file that belongs to someone else now answer `404` with `File not found` instead of `401`, so the answer no longer says the file exists. The `Content-Type` of JSON answers reads `application/json;charset=utf-8` instead of `application/json`, which matters only to a script that compares the whole header.

Downgrading in place is not supported. To go back to 3.2.0, restore the database and uploads backup taken before upgrading, as described in [Rollback](#rollback). The first time someone signs in with their password on the new version, Flare stores it again as Argon2id, which 3.2.0 can't check, and passwords set on the new version, for accounts and files, are Argon2id too. Without the backup, each of those accounts needs a password reset on 3.2.0, and those file passwords must be set again.

### Upgrading from 3.1 to 3.2

Flare 3.2 adds an MCP server for AI agents, visual search, PP-OCRv6 text reading, resumable folder uploads, and reworked Upload, Paste, Links, and Profile pages. Use the normal backup and upgrade steps above. The official image applies seven database migrations, which only add tables, columns, and indexes, so allow a short pause in writes on a large instance. Nobody is signed out, and no environment variable is required. Existing API tokens, upload tokens, downloaded screenshot tool configs, and scripts keep working.

Work through the items that apply to your installation. The sections after this one have the details.

- **Every installation.** Reading text in images now runs in its own process: about 400 to 600 MB while it reads, stopping after an idle minute. With background OCR on, Flare can download the 31 MB model from Hugging Face five seconds after startup. Otherwise it downloads on the first manual request. See [OCR with PP-OCRv6](#ocr-with-pp-ocrv6).
- **Servers without internet access.** Set [`FLARE_OCR_MODEL_DIR`](./configuration#core-environment-variables) to a directory that already holds the model, and `FLARE_VISUAL_SEARCH_MODEL_DIR` if you plan to turn on visual search.
- **New features that start off.** The [MCP server](#mcp-server) and [visual search](#visual-search) stay off until an administrator turns them on. Before turning on the MCP server, check that `NEXTAUTH_URL` is the address agents will use and that your proxy passes `/.well-known/` to Flare; see [agent sign-in](./reverse-proxy#agent-sign-in).
- **A reverse proxy sits in front of Flare.** Browser uploads now send parts of up to 1 GiB on local storage and step down on their own when the proxy answers `413`. Maximum upload size can be set in TB or to **No limit**. If you raise it, raise the proxy's body limit too; see [align all upload limits](./reverse-proxy#align-all-upload-limits). On S3, [bucket CORS](./storage#direct-browser-uploads-to-s3-cors) lets browser parts skip the proxy.
- **You watch for errors under load.** File delivery now has per-process admission and stream limits. Past them, requests answer `503` with `Retry-After: 1` instead of waiting, and S3 reads and writes use separate connection pools; see [connection pools and stream limits](./storage#connection-pools-and-stream-limits).
- **You build your own image `FROM flintsh/flare` or run extra tools in the container.** The image no longer has compilers, Python, or Git, and since 3.2.2 no package manager either; see [what the image contains](./docker#what-the-image-contains).
- **Source installs.** Install ffmpeg for [video thumbnails](#video-thumbnails), or set `FLARE_FFMPEG_PATH`.
- **Custom API clients and scripts.** Endpoints, fields, and authentication are unchanged, and responses only gain fields, such as the file's `id` in upload answers. Two things are looser: authenticated uploads are no longer limited to 30 starts a minute per client IP (set [`FLARE_UPLOAD_RATE_LIMIT`](./configuration#core-environment-variables) for a per-account cap), and a file sent as `application/octet-stream` is stored as the type its bytes are instead of being refused. `POST /api/urls` takes a `code`, which older versions ignore. See [upload errors and limits](/api/files#upload-errors-and-limits) and [connections and upload settings](#connections-and-upload-settings).
- **Screenshot tools.** Configs downloaded earlier keep using the account upload token, now under **Profile → Integrations → Older setups**.

Downgrading in place is not supported. To go back to 3.1, restore the database and uploads backup taken before upgrading, as described in [Rollback](#rollback). Settings saved on 3.2 that 3.1 doesn't know, such as an upload size in TB or **No limit**, are not read correctly by 3.1.

### Connections and upload settings

This change lets a named token carry [upload settings](/api/authentication#upload-settings-on-a-token), gives each screenshot tool its own connection in **Profile → Integrations**, and lets upload profiles save a folder.

- **Database.** Migration `20261209000000_connection_upload_settings` adds two empty, nullable columns to `ApiToken`: `uploadOptions` and `tool`. It changes no rows. Normal image startup applies it; source deployments run `bun x prisma migrate deploy` before starting the updated app.
- **Existing tokens.** Every existing token uploads exactly as before: none has settings of its own, and a token bound to a profile stays bound with the same refusals.
- **Existing screenshot tool files.** ShareX, iTake, Flameshot, Spectacle, and Bash files downloaded earlier carry the account upload token and keep working. That token is under **Profile → Integrations → Older setups**. A tool connected from now on gets its own named token, which can be downloaded again or deleted without touching the others.
- **Folders in profiles.** Once an account's default upload profile saves a folder, every upload that names no folder is filed there, including uploads from scripts and tools, while the account's role has `folders.manage`; without it the saved folder is ignored. Send `X-Upload-Folder: none` from a script that must keep its uploads unfiled.
- **Deleting a profile** hands its settings to the tokens bound to it in the same change: each is unbound and keeps the profile's settings as its own, so its uploads don't change and it still refuses other settings.
- **Environment and settings.** No new variable or saved setting.

To roll back, follow [Rollback](#rollback). An older image ignores the new columns. A token whose restrictions come only from its own settings, including one that kept a deleted profile's settings, then accepts whatever its requests ask for, and a tool's connection becomes a plain upload token. Before switching back, remove or replace tokens that rely on settings of their own.

### Data exports

Migration `20261206000000_data_exports` adds the `DataExport` table that tracks each account's prepared export. Normal image startup applies it, and every application process starts the export and expiry workers; database leases coordinate them across replicas. Prepared ZIPs live under `.exports/` in the configured storage and are removed when they expire, after the time set in **Settings → Storage → Keep finished data exports for** (3 days by default). Profile's **Export all data** now prepares the archive in the background instead of streaming it in the request, so a proxy timeout no longer cuts off a large export. See [data exports](./storage#data-exports) for storage needs.

To roll back, follow [Rollback](#rollback). Older images ignore the table, and prepared ZIPs left under `.exports/` can be deleted by hand.

### OCR with PP-OCRv6

Flare 3.2 reads text in images with PP-OCRv6 instead of Tesseract. On 13 generated test images (light and dark screenshots, code, a receipt photo, a tilted poster, small print) it found 98% of the words, where Tesseract found 79%. **Nothing is read again on its own**, so the upgrade adds no work to a running instance.

- **Text already read.** It stays as it is and stays searchable. Settings → General counts these images under **Text in images** and offers to read them again; [**Index existing files**](/admin/#index-existing-files) does that in the background, newest first, and can be paused. A re-read that fails keeps the earlier text. Automatic tag rules on extracted text run on the new text, so a re-read can add tags that the old text didn't match; it never removes tags.
- **Database.** The official image applies one migration, `20261205000000_modern_ocr`: it adds three columns to `File`, `ocrModel` (which model read the text; empty for text Tesseract read), `ocrQueued` (false; set when **Index existing files** asks for text to be read, or an upload or **Extract text** waits for the model) and `searchIndexedAt`, an index on `searchIndexedAt`, a small partial index on the files with `ocrQueued` set, and an empty `SearchIndexActivity` table for the live view in Settings. No rows change. Files already waiting for visual search when you upgrade are indexed as before, and their text is left alone. Source deployments run `bun x prisma migrate deploy` before starting the updated app.
- **The model.** 31 MB, downloaded from Hugging Face into `uploads/.models/pp-ocrv6-small` once OCR is on, or the first time someone chooses **Extract text**. Offline servers set [`FLARE_OCR_MODEL_DIR`](./configuration#core-environment-variables). While it downloads, an upload or **Extract text** waits for it. If the download fails, uploaded images wait in the indexing queue without failing, and Flare reads them once a later download works; you don't need to choose **Index existing files**. With **Read text in images** off, **Extract text** answers that Flare is getting ready, and is asked again later. Files queued by **Index existing files** wait the same way.
- **Image size.** Tesseract is gone from the image. OCR uses the ONNX runtime visual search already ships, so the image gets no larger.
- **Memory.** Reading runs in a separate process that stops after an idle minute and reads one image at a time, however many requests and background files wait: about 400 to 600 MB while it reads, up to about 1 GB for a moment on a large photo. Tesseract ran inside the web server.
- **Languages.** Tesseract read English only. PP-OCRv6 reads Latin-alphabet languages, Chinese and Japanese, but not Cyrillic, Korean, Arabic or Thai.
- **SVG and BMP.** SVG and BMP images are no longer read for text. Text Tesseract read from one stays; **Index existing files** lists a BMP whose text it asked for as one that can't be read.
- **Leftover file.** Tesseract downloaded `eng.traineddata` into Flare's working directory. You can delete it.

Rollback: an older image ignores the new columns and table and keeps using the text that is there, including text PP-OCRv6 read. Drop `File.ocrModel`, `File.ocrQueued`, `File.searchIndexedAt` and `SearchIndexActivity` afterwards if you want them gone, and delete `uploads/.models/pp-ocrv6-small`.

### Visual search

Flare 3.2 can find images and videos by what they show. **It is off after the upgrade**, and search works exactly as before until someone with `settings.general` turns on [visual search](/admin/#visual-search) in **Settings → General**.

- **Database.** The official image applies one migration, `20261204000000_visual_search`: it adds empty `FileVisualIndex` and `SearchIndexFailure` tables and a nullable `searchIndexPendingAt` column with an index on `File`. No rows change, and nothing is queued. Source deployments run `bun x prisma migrate deploy` before starting the updated app.
- **Saved settings.** `general.visualSearch.enabled` starts as `false` without a configuration migration.
- **Rolling builds with visual search already on.** Earlier builds showed many weak matches. After updating, searches show fewer, closer ones with the vectors already stored; nothing is indexed again. See [how matches are scored](/admin/#visual-search).
- **Image size.** The image gains the ONNX runtime for its own platform, about 47 MB on amd64 and 25 MB on arm64. The model is not in the image: it downloads (156 MB) only when visual search is turned on, into `uploads/.models`, so it survives later updates on the uploads volume. Offline servers set [`FLARE_VISUAL_SEARCH_MODEL_DIR`](./configuration#core-environment-variables).
- **Existing files.** Nothing is indexed until an administrator chooses [**Index existing files**](/admin/#index-existing-files). The same button reads text in images uploaded while OCR was off, which earlier versions never did.
- **Background work.** Each process gains a [search indexing worker](#background-workers) that checks every 15 seconds for queued files and does nothing while none are queued.
- **Backups.** The vectors are in the database, about 0.5 KB an image. `uploads/.models` can be left out of backups; Flare downloads it again.

Rollback: an older image ignores the new table, column and setting. Drop `FileVisualIndex`, `SearchIndexFailure` and `File.searchIndexPendingAt` afterwards if you want them gone, and delete `uploads/.models`.

### MCP server

Flare 3.2 includes an [MCP server](/admin/agents) that lets AI agents work with an account's files, archives, upload profiles, and settings. **It is off after the upgrade**, and nothing changes until someone with `settings.security` turns it on in **Settings → Access**: its routes answer `404`, Profile shows nothing about agents, and existing API tokens, upload tokens, and sessions work exactly as before. Turning it on later gives none of them access to it either; an agent connects only after a person signs it in through the browser or creates a token for it.

- **Database.** The official image applies two migrations that add empty tables and change no rows: `20261121000000_agent_transfers` adds `AgentTransfer` with three indexes, and `20261122000000_agent_sign_in` adds `OAuthClient`, `OAuthCode`, `AgentConnection`, and `AgentToken` for [agent sign-in](#agent-sign-in). Source deployments run `bun x prisma migrate deploy` before starting the updated app.
- **Saved settings.** `general.mcp.enabled` and `general.mcp.administration` start as `false` on existing instances without a configuration migration. Administration through MCP adds no table or migration; turning it off rewrites the scopes of existing tokens and connections in the same save.
- **Environment.** No new variable. If you plan to turn the server on, check that [`NEXTAUTH_URL`](./configuration#mcp-server) is the address agents will use, since they sign in at it, that your proxy [passes `/.well-known/` to Flare](./reverse-proxy#agent-sign-in), and review what that section says about proxy body limits and access logs.
- **Background work.** Each process gains a [cleanup worker](#background-workers) that deletes expired transfer URLs and what [agent sign-in](#agent-sign-in) leaves behind every 15 minutes. It does nothing while the server is unused.
- **API tokens.** The token form gains scopes that only the MCP server honors. They appear only while the server is on, and the REST API ignores them, so existing integrations and the [OpenAPI document](/api/authentication#scope-reference) are unchanged.
- **Audit log.** Once agents are in use, each of their tool calls is an event in category `mcp`, and their sign-ins and connections are events in category `authentication`.
- **Sessions and security changes.** Signing an account out everywhere, a new password or sign-in address, and changes to two-factor authentication or passkeys now also disconnect the agents that account signed in. Nothing changes for an account that has none, and named tokens are untouched as before.

Rollback: an older image ignores the five new tables and the saved `general.mcp` setting, and its token form does not offer the new scopes. Tokens created with them keep working on the REST API for the scopes that existed before, and agents that signed in simply have nowhere to connect. Drop the tables afterwards if you want them gone: `AgentToken`, `AgentConnection`, and `OAuthCode` before `OAuthClient`, which they refer to.

#### Agent sign-in

Signing in keeps four kinds of rows, all small:

| Table             | Holds                                                                            | Removed                                                                                                    |
| ----------------- | -------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `OAuthClient`     | A client's registration: the name it gave and its redirect addresses             | 24 hours after registering if nobody approved it, and the oldest beyond 500 unapproved; kept once approved |
| `OAuthCode`       | The digest of a code a person approved, for 60 seconds                           | Once expired, and when its account is signed out everywhere                                                |
| `AgentConnection` | One agent a person signed in: the account, the client's name, the scopes granted | Once it has ended, or has no token left                                                                    |
| `AgentToken`      | Digests of one access token and its refresh token                                | With its connection, or 90 days after it was issued                                                        |

No token or code is stored in a readable form, so a database backup holds nothing an agent could be impersonated with. Restoring a backup brings back the connections as they were: an agent whose refresh token is newer than the backup has to sign in again, and one you disconnected after the backup is connected again until you disconnect it. Deleting an account deletes its codes, connections, and tokens. Registering needs no account, which is why unapproved registrations are bounded by the hourly limit, the 24 hours, and the cap of 500.

The [transfer URL cleanup worker](#background-workers) does this removal in the same run, every 15 minutes in each process. An upload URL whose upload started but never finished is kept for 24 hours before that cleanup removes it. If it fails, the log has `Agent sign-in cleanup unavailable; retrying on the next run.` under `mcp-transfers`, and nothing is lost: expired codes and tokens are refused when presented whether or not their rows are still there.

Rotating `NEXTAUTH_SECRET` does not disconnect agents, since tokens are checked by digest. It only makes sign-ins that are waiting on the consent screen start again.

### Video thumbnails

Flare 3.2 shows a frame from each video on library cards, shared folder tiles, **View content**, the share page player, and [link previews](/guide/embeds), instead of a video icon and a generic picture. There is no setting to change. The official image applies one migration, `20261114000000_video_frames`, which adds an empty `VideoFrame` table and changes no rows.

- **Official image.** It now includes ffmpeg. Nothing else is needed, and the image is still smaller than 3.1.0's.
- **Source installs.** Install ffmpeg on the server, or set [`FLARE_FFMPEG_PATH`](./configuration#core-environment-variables). Without it Flare works as before, logs `Video thumbnails are off` once, and video cards keep their icon.
- **Frames are saved in the database.** A new upload's frame is made right after it is published. A video uploaded before the update gets its frame the first time it is shown, once; after that it comes from the database, also after restarts. A frame is a WebP picture of usually 20 to 150 KB, kept with its file and deleted with it, so the database and its backups grow by that much per video.
- **CPU.** The first time each existing video is shown after the update takes some CPU: Flare runs at most two ffmpeg processes at a time, each on one thread, and a frame takes about a quarter to half a second of one core for 1080p video. Share pages never wait for it.
- **S3 storage.** ffmpeg reads videos through short-lived signed URLs, so the app server must be able to reach the bucket's endpoint.
- **A CDN or caching proxy sits in front of Flare.** Public video frames are cached for a year at `/api/files/{id}/thumbnail?w=…`, like image thumbnails. A video without a frame answers `404` that browsers may keep for ten minutes.
- **Link previews already posted** keep the generic picture until the link is pasted again.

Rollback: an older image leaves the `VideoFrame` table alone, and the database still deletes a file's frame with the file. Return to the older image as usual; drop the table afterwards if you want the space back.

### Upgrading from an older version

You can update straight to the latest image: it applies every migration you are missing. The upgrade notes for older versions are in the handbook of the release they belong to. Work through each one from your version up, then the ones above.

| From  | Notes                                                                                                                      | Check before you start                                                                                                                                                                                          |
| ----- | -------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 3.0.1 | [Upgrading to 3.1](https://flintsh.github.io/Flare/versions/v3.1.0/hosting/maintenance.html#upgrading-from-3-0-1-to-3-1)   | Custom CSS for share pages, S3 settings that were never completed, and caching rules for thumbnails                                                                                                             |
| 3.0   | [Upgrading to 3.0.1](https://flintsh.github.io/Flare/versions/v3.0.1/hosting/maintenance.html#upgrading-from-3-0-to-3-0-1) | A security release: purge everything cached under `/api/files/` from a CDN, and check whether the database port was reachable                                                                                   |
| 2.1   | [Upgrading to 3.0](https://flintsh.github.io/Flare/versions/v3.0.0/hosting/maintenance.html#upgrading-from-2-1-to-3-0)     | Everyone signs in again. Keep `NEXTAUTH_SECRET`, stop every old process first, and replace `role` with [roles](/admin/roles) in custom dashboard clients. Uploads that are still unfinished have to start again |
| 2.0   | [Upgrading to 2.1](https://flintsh.github.io/Flare/versions/v2.1.0/hosting/maintenance.html#upgrading-from-2-0-to-2-1)     | `copyText` in upload answers is always the plain share-page URL                                                                                                                                                 |

### Rollback

An older image may not understand a newer database schema. Do not assume changing an image tag reverses migrations. The dependable rollback is the recorded old image **plus its matching pre-upgrade database and file backup** in a clean restore environment. Account for new uploads and account changes made since that backup before switching traffic.

### PostgreSQL upgrades

Upgrade PostgreSQL separately from Flare. Keeping `postgres:16-alpine` within PostgreSQL 16 is different from changing the database major version. A new major image cannot simply reuse an old major's data directory. Use a planned logical dump/restore or the PostgreSQL-supported upgrade procedure, and test with an isolated restored instance first. Keep database storage private and monitor its own health and disk use.

### Text search index

Two indexes on lowercase file names and the text read in images let PostgreSQL find a word without reading every file. **Files** uses them when a search has three letters or digits in a row. They need PostgreSQL's own `pg_trgm` extension, which the `postgres` images include.

A new installation has them from the start. An upgrade adds them only while the `File` table is smaller than 8 MB, about 5,000 images with 170 words each or 30,000 files without text, because uploads wait while they are built. On a larger table, or when the server doesn't have or allow `pg_trgm`, startup goes on without them: searches find the same files, only slower. Add them yourself while Flare runs. If you aren't sure whether you have them, run the commands anyway; they skip what is already there:

```sh
docker compose exec db psql -U flare -d flare \
  -c 'CREATE EXTENSION IF NOT EXISTS pg_trgm' \
  -c 'CREATE INDEX CONCURRENTLY IF NOT EXISTS "File_name_trgm_idx" ON "File" USING gin (lower("name") gin_trgm_ops)' \
  -c 'CREATE INDEX CONCURRENTLY IF NOT EXISTS "File_ocrText_trgm_idx" ON "File" USING gin (lower("ocrText") gin_trgm_ops)' \
  -c 'ANALYZE "File"'
```

With 200,000 files, 90,000 of them images with text, this takes about 25 seconds and 110 MB of disk space, and uploads go on meanwhile. If it is interrupted, remove both with `DROP INDEX IF EXISTS "File_name_trgm_idx", "File_ocrText_trgm_idx"` before you try again. A backup of a database with the indexes needs `pg_trgm` on the server you restore it to.

## Secrets and key rotation

Flare encrypts saved SMTP passwords, token-bearing mail payloads, webhook signing secrets, and copies of invite tokens. The active encryption key for those values is `FLARE_EMAIL_ENCRYPTION_KEY` or its `_FILE` equivalent, otherwise `NEXTAUTH_SECRET`. Invite links are looked up by a digest, so they keep working after a key change, but their creators can no longer copy them again; send new invites if needed.

Preserve the same effective key during recreation and restores, and give every replica the same keys. Introducing a dedicated key that differs from the previous fallback is a key change too. Setting a new key does not automatically re-encrypt database values.

For planned encryption rotation, pause email and webhooks, handle or cancel queued work, and retain a recovery copy of the old key. After changing the key, re-enter SMTP credentials and recreate webhooks with newly shared receiver secrets; issue fresh account links as needed. Existing encrypted webhook secrets cannot be recovered using the new key. A dedicated email key separates email/webhook encryption from session-secret rotation. Authenticator secrets still depend on `NEXTAUTH_SECRET`: changing it without an authenticated re-enrollment or a separately implemented migration makes existing authenticators unreadable. Preserve the old secret. Flare does not provide automatic authenticator key rotation: a planned change requires users to disable their authenticators while the old key is active, then enroll again after rotation, or a separately reviewed data migration. Keep tested alternative administrator access throughout that process. If a key was lost unexpectedly, use a registered passkey or the recovery method permitted by the account: password plus an authenticator recovery code when the passkey requirement is off, or a dedicated passkey recovery code when it is on. Recovery hashes remain usable without decrypting the old authenticator. Use the five-minute proof window after an eligible recovery sign-in to disable the unreadable authenticator and arrange re-enrollment; the last matching recovery code is sufficient to begin that repair.

For an email lockout, `FLARE_EMAIL_ENABLED=false` disables sending and local verification enforcement. It does not repair encryption, change passwords, disable two-factor authentication or SSO, remove passkeys, turn off a passkey requirement, or restore webhook secrets. Use the [email recovery workflow](/admin/email#recover-from-an-email-lockout).

## Account storage cleanup

Deleting an account from Profile or Users commits account removal and durable cleanup jobs together, using the objects' recorded storage locations. Storage work starts after the commit. Rejected deletions, including the last-administrator safeguard, leave the account and bytes intact. The queue also covers files deleted from the library, with a folder or tag, by a moderator or through the [MCP server](/api/mcp). It handles avatar replacement, removal and failed publication, and [data export](/guide/account#export-your-data) ZIPs that are replaced, cancelled or expire. Scheduled file expiration uses its own worker.

For an individual file deletion through **View content**, the file route or MCP, Flare tries storage immediately after committing the change. The job becomes available for retry after 30 seconds if that attempt fails or Flare stops before acknowledging it. For older files with no target, individual and bulk library selections use the active provider at deletion time if available. When it cannot be identified, the job stays for review.

Large libraries are copied into the queue directly by PostgreSQL in bulk, and their per-file `file.delete` audit events are written the same way, in the same transaction. Account deletion has a **120-second database transaction budget**; other account mutations keep their normal limits. This is an upper bound, not a promised completion time. If the request times out, check whether the account still exists before retrying. A failed transaction rolls back both account removal and the queued work.

Flare checks for due work across queues every **5 seconds**. The storage worker also checks once a minute and goes on at once after a round that deleted something. It allows **4 active jobs globally** across app processes. A claimed job has a **2-minute lease**. An expired lease can be claimed after a process stops. A missing object counts as success. Except for unknown storage targets, failed jobs retry after **30 seconds**, doubling up to **1 hour** between attempts, with no retry limit. Successful jobs are removed. Pending jobs survive restarts. Keep at least one application process running to make progress.

**When storage stops answering.** A job that hasn't found the storage and deleted the object within **90 seconds** counts as a failed attempt and is retried like any other. On S3 the request is cancelled. A local delete can't be cancelled: it keeps one of the process's file system threads busy until the volume answers, and every retry takes another. Once all are taken, other file reads and writes in that process wait too, so fix or remount the volume and restart the app. Jobs waiting on hung storage count toward the 4 active jobs, so cleanup on other storage can be delayed meanwhile. An object may be sent a second delete, which is harmless.

Jobs record the path, former owner ID, provider, and nonsecret storage identity captured when the object was written. They do not store a copy of storage credentials:

- Local jobs always use the local filesystem, even if the instance now uses S3. Keep the original uploads volume mounted until its cleanup is complete.
- S3 jobs use fresh saved credentials only when the saved **bucket, region, endpoint, and path-style setting** match the recorded target. Changing credentials for that same target permits subsequent retries. Changing its identity leaves the job pending; cleanup never falls back to local storage or deletes the same key in another bucket. Matching saved S3 settings can process jobs even when the active provider is local.
- When the recorded target is missing, invalid, or inconsistent with the provider, the worker records `storage.delete_failed` and marks the job `blocked` with **Storage provenance is unknown**. Existing jobs stop retrying on their next attempt after upgrade. The path and owner ID remain available for [operator repair](#resolve-an-unknown-storage-target). Restoring current S3 settings does not resolve missing history, and a file path alone is not evidence of which backend stored it.
- Uploaded avatars retain their app-owned path and provider independently of the displayed profile image URL. The exact legacy `/avatars/{accountId}.jpg` path is known local storage. Older `/api/avatars/{accountId}.jpg` or public URLs ending in the account's own avatar key retain that key as unknown provenance for review. Arbitrary external URLs never determine a backend or authorize deleting a different account's object.

### Inspect pending cleanup

**Settings → Maintenance** shows waiting, failed, and blocked cleanup jobs, retries failed ones, and dismisses blocked ones; see [Maintenance & health](/admin/maintenance). For more detail, or to repair a job, inspect the queue with read-only SQL. With the documented Compose deployment:

```sh
docker compose exec -T db psql -U flare -d flare -c \
  'SELECT provider, status, "writePending", count(*) AS objects FROM "StorageDeletion" GROUP BY provider, status, "writePending" ORDER BY provider, status, "writePending";'

docker compose exec -T db psql -U flare -d flare -c \
  'SELECT id, "ownerId", path, provider, target, status, "writePending", attempts, "availableAt", "leaseUntil", "lastError" FROM "StorageDeletion" ORDER BY "createdAt" LIMIT 50;'

docker compose logs --tail=150 flare
```

`writePending = true` protects an unfinished avatar write and excludes it from cleanup claims. `availableAt` is the earliest next attempt for an eligible pending job; `leaseUntil` describes an in-progress claim. `attempts` includes claims recovered after a crash. Logs use the `storage-cleanup` component, and `lastError` gives a sanitized recovery hint. Treat owner IDs and storage details as private when sharing diagnostics.

For **Storage provenance is unknown**, verify the original object location using deployment history, storage inventories, and backups. A migrated job's `previousProvider` and `previousTarget` are hints, not a verified deletion target. Do not assign every unknown job to the current backend or infer S3 ownership from an arbitrary profile-image URL.

For **Storage deletion failed**, check storage reachability, credentials, delete permissions, and local-volume ownership. For **Storage target changed**, compare `target` with the saved S3 settings. Plan maintenance to restore the original matching target and valid credentials, let cleanup complete, then resume the storage migration. Do not rewrite a job's target to a different bucket or discard a pending row to make the count disappear. Wait until its next `availableAt`; restarting the app does not bypass the retry schedule.

Jobs whose `ownerId` is `instance` delete favicons an administrator replaced or removed under **Settings → Appearance → Favicon**; they belong to no account. Each replaced or removed favicon queues both `uploads/favicons/<version>.png` and `uploads/favicon.png`, where earlier versions kept it; the job for whichever is missing completes without deleting anything.

An empty queue means no jobs remain. Dismissing a blocked job also removes it from the queue and leaves the bytes in place. Check backups, S3 object versions, external caches and objects left by older deletions separately. Flare has no account undelete operation.

### Resolve an unknown storage target

This is an operator repair, not a bulk backfill. First identify the job's exact object path and verify the original backend using storage inventories, deployment history, and backups. A matching filename in the current bucket is not enough: the same key can exist in more than one backend. Preserve the old diagnostic values with your maintenance record.

Stop **all application replicas and other writers**, including old versions, before editing cleanup or storage metadata. The Compose command below stops only the documented deployment's app service; stop any additional processes separately. Back up the database before making the repair.

For one verified local-storage job with provider `unknown`, replace both placeholders with the inspected job ID and path. If a blocked row has a malformed target but a named provider, replace `provider = 'unknown'` in the WHERE clause with the exact recorded provider check and `AND status = 'blocked'`. The update sets the job back to `pending` so the worker can claim it after restart:

```sh
docker compose stop flare
docker compose exec -T db psql -U flare -d flare \
  -v ON_ERROR_STOP=1 \
  -v cleanup_id='VERIFIED_JOB_ID' \
  -v cleanup_path='uploads/VERIFIED_OBJECT_PATH' \
  -v storage_target='{"provider":"local"}' <<'SQL'
UPDATE "StorageDeletion"
SET provider = (:'storage_target'::jsonb)->>'provider',
    target = :'storage_target'::jsonb,
    status = 'pending', "availableAt" = NOW(),
    "leaseId" = NULL, "leaseUntil" = NULL,
    "lastError" = NULL, "updatedAt" = NOW()
WHERE id = :'cleanup_id' AND path = :'cleanup_path' AND provider = 'unknown'
RETURNING id, path, provider, target, "writePending";
SQL
```

For a verified S3 job, supply its original target instead of the local JSON. Include all five fields; use an empty endpoint string for the AWS regional default. Never put access keys or secrets in this value:

```json
{
  "provider": "s3",
  "bucket": "verified-original-bucket",
  "region": "verified-region",
  "endpoint": "",
  "forcePathStyle": false
}
```

The update must return exactly the intended row. If it returns none, inspect the ID, path, and current state; do not broaden the condition to unrelated jobs. Matching saved S3 settings and valid current credentials are still required when the worker resumes. This repair preserves `writePending`; handle a retained writer separately below before restarting the app.

### Recover an interrupted avatar write

New avatar uploads create a durable `writePending = true` record before storage I/O. A successful publication removes that record and saves the new avatar's path/target; a settled failed upload releases the record for normal cleanup. Replaced and administratively removed avatars also use the durable queue. Each upload has a unique key, so cleaning up an older attempt cannot delete a replacement.

If the process crashes, or cannot update PostgreSQL after the write settles, `writePending` can remain true. These rows have **no automatic timeout** and the worker cannot claim them. Their presence may represent an active upload, not a failure. Do not release a row merely because it is old: a writer could otherwise finish after cleanup had already removed the object.

After stopping **every possible writer** and the cleanup workers, verify the retained row's exact key and target. Resolve unknown provenance first if needed. Release only that inspected row:

```sh
docker compose exec -T db psql -U flare -d flare \
  -v ON_ERROR_STOP=1 \
  -v cleanup_id='VERIFIED_JOB_ID' \
  -v cleanup_path='uploads/avatars/VERIFIED_AVATAR_KEY.jpg' <<'SQL'
UPDATE "StorageDeletion"
SET "writePending" = false, status = 'pending', "availableAt" = NOW(),
    "leaseId" = NULL, "leaseUntil" = NULL,
    "lastError" = NULL, "updatedAt" = NOW()
WHERE id = :'cleanup_id' AND path = :'cleanup_path' AND "writePending" = true
RETURNING id, path, provider, target, "writePending";
SQL
```

Once the selected repairs are verified, restart the app with `docker compose start flare` and inspect the queue. The worker now retries deletion normally. Do not remove the row to dismiss the warning: it is the durable record needed to clean up those bytes.

## File expiry jobs

Each scheduled [file expiration](/guide/uploading#set-an-expiration) is a row in the `Event` table. Every application process checks for due rows every **5 seconds** and claims up to 10 at a time with a conditional database update, so two processes never apply the same expiration. A claim that hasn't finished after **5 minutes**, for example because its process stopped, is claimed again, and failure recording checks the active claim timestamp so a stalled worker whose lease expired cannot overwrite a replacement worker's claim. A failed attempt is retried **1, 5 and 30 minutes** later. If the last retry fails too, the row is marked `FAILED`, and the file is kept and made private. Access doesn't wait for the row: from its recorded time a file counts as private. After an update from 3.2.2 or earlier, this also closes files whose expiration failed before; **Files** still shows those as public, and choosing **Private** and then **Public** shares one again. Completed and failed rows are deleted **30 days** after they finish. Pending rows survive restarts, so restoring a backup restores them too.

When ten or more files are due, a process goes on with the next ten at once, as long as at least one of the last ten was applied.

Inspect expiry jobs with read-only SQL:

```sh
docker compose exec -T db psql -U flare -d flare -c \
  "SELECT status, count(*) FROM \"Event\" WHERE type IN ('file.schedule-expiration', 'file.expired') GROUP BY status ORDER BY status;"

docker compose exec -T db psql -U flare -d flare -c \
  "SELECT id, payload->>'fileId' AS \"fileId\", payload->>'action' AS action, \"scheduledAt\", status, \"retryCount\", \"failedAt\", error FROM \"Event\" WHERE type IN ('file.schedule-expiration', 'file.expired') AND (status = 'FAILED' OR \"retryCount\" > 0) ORDER BY \"failedAt\" DESC LIMIT 50;"
```

`error` holds the most recent failure, and logs use the `file-expiry` component. For storage errors, check storage reachability, credentials and delete permissions as for [account storage cleanup](#inspect-pending-cleanup). Treat file IDs as private when sharing diagnostics.

## Background workers

Background work runs inside the application. Each process starts these workers when it starts, so no separate worker service is needed, but a stopped process runs none of them:

| Worker                                                                                                         | Runs                                                                           | Log component      |
| -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ------------------ |
| [Rate-limit and login-history cleanup](#sign-in-record-cleanup)                                                | Every 60 seconds                                                               | `security-cleanup` |
| [Audit retention](../admin/audit#retention-and-operational-limits), only with `FLARE_AUDIT_RETENTION_DAYS` set | 1 minute after start, then hourly                                              | `audit-retention`  |
| [Account storage cleanup](#account-storage-cleanup)                                                            | 5 seconds after start, when work is due, and every 60 seconds                  | `storage-cleanup`  |
| [File expiry](#file-expiry-jobs)                                                                               | Every 5 seconds                                                                | `file-expiry`      |
| [Data exports](storage#data-exports), building ZIPs                                                            | 1 second after start, when work is due, and every 60 seconds                   | `data-exports`     |
| [Data export expiry](storage#data-exports)                                                                     | 5 seconds after start, then every 60 seconds                                   | `data-exports`     |
| [Email delivery](../admin/email#limits-and-delivery-history)                                                   | When work is due, and every 60 seconds                                         | `email`            |
| [Webhook delivery](../api/webhooks#retries-and-delivery-states)                                                | When work is due, and every 60 seconds                                         | `integrations`     |
| [Automatic-tag retries after OCR](../guide/tags#keep-manual-control)                                           | Every 15 seconds                                                               | `ocr`              |
| [Search indexing](../admin/#index-existing-files): visual search, and OCR for existing files                   | 5 seconds after start, then every 15 seconds; without a pause while files wait | `visual-search`    |
| [Unfinished uploads](storage#local-storage) cleanup                                                            | 5 seconds after start, then hourly                                             | `files`            |
| [Transfer URL](../api/mcp#transfer-urls) and [agent sign-in](#agent-sign-in) cleanup for the MCP server        | Every 15 minutes                                                               | `mcp-transfers`    |

For the four workers that run when work is due, each process asks PostgreSQL every **5 seconds**, in one query, whether storage cleanup, data exports, email or webhook deliveries are due, and starts only the workers that have some. Starting a data export starts its worker at once. Work queued by another process is found by the next query. If that query fails, the `startup` component logs `Could not check for due background work; retrying shortly.`

A failed run logs one warning, such as `Email worker could not process mail; it will retry on the next poll.`, without the underlying error, which can contain credentials, query parameters or message contents. The next run tries again.

Each worker starts on its own, so one that fails to start can't keep the others from starting. The `startup` component logs `Startup tasks failed` with the task's name and continues.

### Sign-in record cleanup

Every **60 seconds**, each process removes at most **1,000** authentication rate-limit counters whose window ended more than **24 hours** ago. An expired counter no longer blocks anyone while it waits for this. The same worker removes login history older than **90 days** and the rows of sessions that expired more than 90 days ago. A revoked session stops working at once, without waiting for it.

## Monitoring and routine checks

| Signal                                | Why it matters                                                                                                                                                  |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/api/health` responds                | Web process liveness only; the endpoint does not query PostgreSQL, storage, or SMTP                                                                             |
| Disk free space and inodes            | Local uploads, temporary files, database, and logs can fill disk independently                                                                                  |
| Memory and CPU                        | Large uploads, [OCR](../admin/#background-image-ocr) and [visual search](../admin/#visual-search) indexing increase resource use                                |
| Database reachability and connections | Authentication, settings, file records, and durable jobs rely on PostgreSQL                                                                                     |
| Pending account-cleanup jobs          | Storage failures can outlive the deleted account; inspect retries and the recorded target                                                                       |
| Failed file-expiry jobs               | Access becomes private at expiry. A final failure saves private visibility, but the bytes may remain. An administrator can retry the failed job in Maintenance. |
| Failed email/webhook deliveries       | A running web service can still fail external delivery                                                                                                          |
| A periodic upload/download check      | Tests the database-and-storage path together                                                                                                                    |
| Backup age and restore result         | Confirms recovery is practical                                                                                                                                  |

Use `docker compose logs --tail=100 flare` for app diagnostics and `docker compose logs --tail=100 db` for database startup issues. Set `LOG_LEVEL=debug` temporarily when investigating a reproducible problem, then restore your usual level. Review logs before sharing them externally.

Do not remove files directly from the uploads directory as routine cleanup; that leaves database records and usage accounting behind. Use Flare's file/account controls or restore tools that keep both sides consistent. `docker compose down` preserves named volumes, but **`docker compose down -v` deletes them**.
