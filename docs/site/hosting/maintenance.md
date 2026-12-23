---
description: Back up, restore, upgrade, monitor, and move a Flare instance while keeping database records, files, and encryption keys together.
---

# Backups, upgrades, and maintenance

A recoverable Flare instance needs its **PostgreSQL database, file bytes, deployment configuration, and encryption secrets**. The database stores settings as well as accounts, file records, and durable background jobs, including pending account storage cleanup. Exporting an appearance pack or a user's data is useful, but is not an instance backup.

The [archive workspace](/guide/archives) packages or extracts account files. Its generated archives do not include database state, permissions, credentials, configuration, or encryption keys, and its extraction flow does not restore an instance. Back up generated archives and extracted files alongside the rest of the stored file bytes. Existing installations retain their current files and sharing settings; archive operations create new outputs only when a user requests them. Those outputs default to private/no expiration unless the user explicitly selects an upload profile.

Existing accessible archive links also gain share-page entry browsing and downloads. Their current visibility and password still control access, including private-file and moderator rules. Share pages do not extract into an account; owner-library extraction and creation retain their existing permissions. Browsing reads archives in place with ranged reads, so archives of any size can be browsed without temporary disk space. Plan for up to about 128 MiB of cached archive listings per process, and CPU for the first listing of large TAR.GZ or GZIP files. No migration or new setting is needed. Review [archive processing](./storage#archive-processing) when planning application resources.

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

After a restore or storage migration, open **Settings → Maintenance** ([Maintenance and instance health](/admin/maintenance)) to verify PostgreSQL, run a live storage write/read/delete probe, inspect blocked storage cleanup jobs pinned to an older target, and run a dry-run **Scan storage** check. If PostgreSQL was restored from an older backup than your files, Maintenance's restore guard flags the mismatch and requires typing the exact count before deleting any orphaned objects; if a volume is unmounted or pointed at the wrong bucket, the unmount guard blocks both orphan deletion and missing-record removal.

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

The official image runs database and configuration migrations on startup. It does not require you to manually run `prisma db push`. If a migration fails, the container stops before starting Flare, and `docker compose logs` shows the migration's error followed by `Failed to run migrations`. Earlier images retried a failed migration 30 times, hid its error and reported `Could not connect to database after 30 attempts`. Keep that log and your backup, and follow [The container never becomes healthy](./troubleshooting#the-container-never-becomes-healthy). Settings you saved keep their values; settings sections added by a newer release, such as email, single sign-on, invite limits, and appearance, start with their defaults. Existing email functionality remains disabled on upgrade unless you enable it. Settings → General shows release information and update availability; it does not install the update for you.

Browser tabs left open during the update keep the version they loaded. The first page such a tab opens that it hadn't shown yet loads from the new version in a full page load, once; an upload still running or an unsaved paste makes the browser ask before leaving. If that page still can't load, the tab shows **Couldn’t load this page**, and **Try again** loads it from the server again. People don't need to reload their tabs by hand.

Test sign-in, upload, download, and any integrations you depend on after the update. Avoid unattended movement to `rolling` on an instance whose downtime or data loss would be costly.

### Agent uploads, tokens and activity

This change to the [MCP server](#mcp-server) lets agents upload files of any size and whole folders, set up API tokens and webhooks, and do more of what the web app does. It adds one database migration and no environment variable. If you never turned the MCP server on, nothing changes for the people on your instance.

- **Database.** Migration `20261223000000_agent_uploads` adds a column and an index to `AuditEvent`, a column to `File` and to `AgentTransfer`, and the table `AgentUpload`. It then marks the audit events that agents caused, and the files they uploaded as far as the audit log still knows. With a million audit events, a tenth of them an agent's, and 200,000 files it took about 3 seconds. Source deployments run `bun x prisma migrate deploy` before starting the updated app.
- **Connected agents keep the actions they have.** **Manage tokens and webhooks** is new and part of **Everything in my account**, but an agent connected before does not get it. Add it with **Edit permissions**, then restart the client so it loads the new tools. The other new tools appear for the actions an agent already holds.
- **Limits.** A connection may make 600 calls a minute (before: 120), and have 200 download links and 50 upload URLs waiting (before: 20 of each). Uploads of agents no longer have a limit of their own; they count toward [`FLARE_UPLOAD_RATE_LIMIT`](./configuration#core-environment-variables), if you set it.
- **Upload URLs last longer.** One takes as many files as the agent asked for and works until 24 hours after its last use, where it was good for one file within 15 minutes. See what that means for [access logs](./configuration#mcp-server).
- **Share pages say nothing new** until you turn on [**Show AI agent**](/admin/appearance#sharing).
- **Scripts that call the MCP server.** `save_folder` answers the folder that is there, with `created: false`, where it was an error before. `create_upload_url` still answers `upload_url` and `curl`, and the same request to that URL uploads one file. It answers a repeated request with the stored file only if you send a [`key`](/api/mcp#one-request-for-each-file).

Once any setting or appearance is saved on the new version, the saved appearance names the **Show AI agent** setting. An older image refuses that document, so settings and share pages fail to load there. As with any [rollback](#rollback), return to the old image only together with the database backup taken before upgrading.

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

- **Every installation.** Reading text in images now runs in its own process: about 400 to 600 MB while it reads, stopping after 5 idle minutes. Its 31 MB model downloads from Hugging Face on first use. See [OCR with PP-OCRv6](#ocr-with-pp-ocrv6).
- **Servers without internet access.** Set [`FLARE_OCR_MODEL_DIR`](./configuration#core-environment-variables) to a directory that already holds the model, and `FLARE_VISUAL_SEARCH_MODEL_DIR` if you plan to turn on visual search.
- **New features that start off.** The [MCP server](#mcp-server) and [visual search](#visual-search) stay off until an administrator turns them on. Before turning on the MCP server, check that `NEXTAUTH_URL` is the address agents will use and that your proxy passes `/.well-known/` to Flare; see [agent sign-in](./reverse-proxy#agent-sign-in).
- **A reverse proxy sits in front of Flare.** Browser uploads now send parts of up to 1 GiB on local storage and step down on their own when the proxy answers `413`. Maximum upload size can be set in TB or to **No limit**. If you raise it, raise the proxy's body limit too; see [align all upload limits](./reverse-proxy#align-all-upload-limits). On S3, [bucket CORS](./storage#direct-browser-uploads-to-s3-cors) lets browser parts skip the proxy.
- **You watch for errors under load.** File delivery now has per-process admission and stream limits. Past them, requests answer `503` with `Retry-After: 1` instead of waiting, and S3 traffic uses three separate connection pools; see [connection pools and stream limits](./storage#connection-pools-and-stream-limits).
- **You build your own image `FROM flintsh/flare` or run extra tools in the container.** The image is now based on `node:24-bookworm-slim` without compilers, Python, or Git; see [smaller official image](#smaller-official-image).
- **Source installs.** Install ffmpeg for [video thumbnails](#video-thumbnails), or set `FLARE_FFMPEG_PATH`.
- **Custom API clients and scripts.** Endpoints, fields, and authentication are unchanged, and responses only gain fields, such as the file's `id` in upload answers. Two things are looser: authenticated uploads are no longer limited to 30 starts a minute per client IP (set [`FLARE_UPLOAD_RATE_LIMIT`](./configuration#core-environment-variables) for a per-account cap), and a file sent as `application/octet-stream` is stored as the type its bytes are instead of being refused. See [upload errors and limits](/api/files#upload-errors-and-limits) and [connections and upload settings](#connections-and-upload-settings).
- **Screenshot tools.** Configs downloaded earlier keep using the account upload token, now under **Profile → Integrations → Older setups**.

Downgrading in place is not supported. To go back to 3.1, restore the database and uploads backup taken before upgrading, as described in [Rollback](#rollback). Settings saved on 3.2 that 3.1 doesn't know, such as an upload size in TB or **No limit**, are not read correctly by 3.1.

### Connections and upload settings

This change lets a named token carry [upload settings](/api/authentication#upload-settings-on-a-token), gives each screenshot tool its own connection in **Profile → Integrations**, and lets upload profiles save a folder.

- **Database.** Migration `20261209000000_connection_upload_settings` adds two empty, nullable columns to `ApiToken`: `uploadOptions` and `tool`. It changes no rows. Normal image startup applies it; source deployments run `bun x prisma migrate deploy` before starting the updated app.
- **Existing tokens.** Every existing token uploads exactly as before: none has settings of its own, and a token bound to a profile stays bound with the same refusals.
- **Existing screenshot tool files.** ShareX, iTake, Flameshot, Spectacle, and Bash files downloaded earlier carry the account upload token and keep working. That token is under **Profile → Integrations → Older setups**. A tool connected from now on gets its own named token, which can be downloaded again or deleted without touching the others.
- **Folders in profiles.** Once an account's default upload profile saves a folder, every upload that names no folder is filed there, including uploads from scripts and tools, while the account's role has `folders.manage`; without it the saved folder is ignored. Send `X-Upload-Folder: none` from a script that must keep its uploads unfiled.
- **Deleting a profile** hands its settings to the tokens bound to it in the same change: each is unbound and keeps the profile's settings as its own, so its uploads don't change and it still refuses other settings. A token bound to a profile that was deleted before the upgrade still answers `404` `Upload profile not found.` until its owner opens it in **Edit connection** and saves.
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
- **Memory.** Reading runs in a separate process that stops after 5 idle minutes and reads one image at a time, however many requests and background files wait: about 400 to 600 MB while it reads, up to about 1 GB for a moment on a large photo. Tesseract ran inside the web server.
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

- **Official image.** It now includes ffmpeg. Nothing else is needed, and the image is still [smaller than 3.1.0's](#smaller-official-image).
- **Source installs.** Install ffmpeg on the server, or set [`FLARE_FFMPEG_PATH`](./configuration#core-environment-variables). Without it Flare works as before, logs `Video thumbnails are off` once, and video cards keep their icon.
- **Frames are saved in the database.** A new upload's frame is made right after it is published. A video uploaded before the update gets its frame the first time it is shown, once; after that it comes from the database, also after restarts. A frame is a WebP picture of usually 20 to 150 KB, kept with its file and deleted with it, so the database and its backups grow by that much per video.
- **CPU.** The first time each existing video is shown after the update takes some CPU: Flare runs at most two ffmpeg processes at a time, each on one thread, and a frame takes about a quarter to half a second of one core for 1080p video. Share pages never wait for it.
- **S3 storage.** ffmpeg reads videos through short-lived signed URLs, so the app server must be able to reach the bucket's endpoint.
- **A CDN or caching proxy sits in front of Flare.** Public video frames are cached for a year at `/api/files/{id}/thumbnail?w=…`, like image thumbnails. A video without a frame answers `404` that browsers may keep for ten minutes.
- **Link previews already posted** keep the generic picture until the link is pasted again.

Rollback: an older image leaves the `VideoFrame` table alone, and the database still deletes a file's frame with the file. Return to the older image as usual; drop the table afterwards if you want the space back.

### Smaller official image

Flare 3.2 ships a smaller image that is quicker to pull and to build. The `linux/amd64` image is about 470 MiB to download, where 3.1.0 was 941 MiB, even though it now carries ffmpeg; unpacked, the `linux/arm64` image takes about 1.4 GiB of disk instead of 3.6 GiB for the same contents in the earlier layout. Flare itself runs the same way: the same startup script, migrations, port, health check, user (UID/GID `1001`), and `/app/uploads` volume. There is no database migration and no setting to change.

- **What it contains.** The image is built on `node:24-bookworm-slim` instead of the full `node:24`, and holds Flare's production dependencies and compiled app. `curl`, `openssl`, `ffmpeg`, and the pinned `pnpm` are still there, so `pnpm prisma` commands still work inside the container.
- **What it no longer contains.** Compilers, `make`, Python, Git, `wget`, and other build tools from the full Node.js image, and Flare's development dependencies such as the test runner, linter, and formatter. Earlier images also carried a second copy of every dependency; that is gone.
- **You run extra tools inside the container, or build your own image `FROM flintsh/flare`.** Install what you need with `apt-get install` in your own image layer. A package that compiles native code during `npm install` or `pnpm add` needs `python3 make g++` first.
- **You build from the Dockerfile.** The command is unchanged. The first build after updating downloads the new base image. A build no longer needs the `docs` or `.github` directories. See [build or run from source](./docker#build-or-run-from-source).

Rollback needs nothing beyond returning to the older image.

### Upgrading from 3.0.1 to 3.1

Flare 3.1 makes the app sturdier and faster, adds embed controls, and reworks much of the interface. Use the normal backup and upgrade steps above. The official image applies one database migration, which only adds indexes. Nobody is signed out, and no environment variable is required. The optional `FLARE_CORS_ORIGINS` lets web apps on other sites call the token API; see [cross-origin browser access](./configuration#cross-origin-browser-access).

Work through the items that apply to your installation. The sections after this one have the details.

- **Every installation.** Allow a short pause in writes while the [index migration](#faster-library-uploads-and-previews) runs. Then open the library, a share page, and a video or audio file. Previews are now resized by Flare itself, share pages have a new layout, and media plays in [Flare's own player](#share-page-layout).
- **Default dark theme.** If you never changed your instance's dark colors, it moves to the new, deeper default palette on its own, including an unedited **Midnight**. Changed palettes and the other presets keep their colors. To adopt the new one, choose **Midnight** again in the Theme tab and publish, which also resets the light palette; **Reset to Flare defaults** also works, but resets the whole theme, classic colors included. See [default dark-mode contrast](/guide/appearance#default-dark-mode-contrast).
- **Browsers.** Flare 3.1 runs on [Next.js 16 and React 19](#next-js-16-and-react-19) and supports Chrome, Edge, and Firefox 111 or later and Safari 16.4 or later.
- **A CDN, caching proxy, or reverse proxy sits in front of Flare.** Keep the query string in the cache key for thumbnails, pass `User-Agent` through, and don't cache share pages by address alone. See [faster library, uploads and previews](#faster-library-uploads-and-previews) and [embeds and link previews](#embeds-and-link-previews).
- **You use custom CSS.** Share page markup, the media players, and the bundled font files changed. Check each share style you use; the [share page layout](#share-page-layout) and [faster library](#faster-library-uploads-and-previews) sections list the selectors and files.
- **Embeds.** Social preview text you set carries over as the [embed card](/guide/embeds)'s title and description. Pick a mode and card in **Settings → Appearance → Embeds**. **Let people design their own** starts on, so accounts with `files.share` can write their own card; turn it off there if you want one embed for every link.
- **You use S3 storage.** Earlier versions could save incomplete S3 settings and then quietly write new files to local disk. Those settings now stop uploads, downloads, and previews until you complete them in **Settings → Storage**. Check your settings before inviting people back, and keep the local `uploads` volume: files written there by the fallback still need [copying to the bucket](./storage#changing-backend-or-bucket). See [S3-compatible storage](./storage#s3-compatible-storage).
- **Custom API clients and scripts.** Requests Flare can't read now answer `400`, `413`, or `415` with a JSON `{ "error" }` instead of `500` or plain text, and some refusal messages changed. Uploads, expiration changes, short-link creation, and upload-token replacement now refuse a browser-cookie request from another origin, sibling subdomains included, with `403`, as other session writes already did; see [browser-session writes](/api/authentication#browser-session-writes). [Named tokens](/api/authentication#send-a-token) can upload and create short links, but can't change an existing file's expiration or replace the upload token. See [answers and errors](/api/endpoint-inventory#answers-and-errors).
- **You watch container health.** The image's health check ignores failures for the first 150 seconds instead of 10, so a start that waits for the database or runs migrations no longer shows `unhealthy`. A failed migration stops the container with its own error; see [The container never becomes healthy](./troubleshooting#the-container-never-becomes-healthy).
- **You build the image or run from source.** The Dockerfile uses `node:24` instead of `node:lts`, which moved to Node.js 26 without Corepack. See [build or run from source](./docker#build-or-run-from-source).

Rollback: the migration only adds indexes, but once any setting or appearance is saved on 3.1, an older image refuses the saved appearance, so settings and share pages fail to load there. Go back to 3.0.1 only together with the database backup taken before upgrading, as described in [Rollback](#rollback).

### Faster library, uploads and previews

Flare 3.1 does less work for each request and sends browsers less. Use the normal backup and upgrade steps above. There is no new setting or environment variable, and links, API responses and saved settings keep their meaning. Review these after updating:

- **Database migration.** `20261112000000_hot_path_indexes` adds four indexes and changes no rows: files by storage path, an account's files by type, pending expiry jobs by their file, and an account's short links by date. Normal image startup applies it; source deployments run `bun x prisma migrate deploy` before starting the updated app. On a database of 120,000 files and 5,000 pending expirations it took under two seconds. Writes to files, expiry jobs and short links wait while their index is built, so allow a short pause and some database disk space on a larger instance.
- **Previews.** Library cards, shared folder tiles and **View content** now ask `/api/files/{id}/thumbnail?w=…`, and Flare resizes the image itself, for private and password-protected images too. `/_next/image` no longer serves them. Each app process keeps the copies it made in memory, up to 64 MiB, and makes them again after a restart, which takes some CPU the first time a screen of images is shown. See [thumbnails](/api/files#thumbnails), and [Image thumbnails fail](./troubleshooting#image-thumbnails-fail) if cards show file icons.
- **A CDN or caching proxy sits in front of Flare.** Public thumbnails stay cacheable for a year, now under addresses that include `?w=`. Keep the query string in the cache key, as CDNs do by default: a rule that ignores it would answer every width, and the request for the original, with whichever copy was cached first.
- **Fonts.** Pages load Inter from two WOFF2 files, `Inter-latin.woff2` on every page and `Inter-other.woff2` only on a page that shows other scripts, such as a Cyrillic or Greek file name. Text looks the same. The two TTF files stay at their addresses for custom CSS that loads them. Flare's own pages use no italic text and no longer load Inter's italic face: custom CSS that sets `font-style: italic` gets the browser's slanted Inter unless it also loads `/fonts/inter/Inter-Italic-VariableFont_opsz_wght.ttf`.
- **Custom CSS.** `--font-inter` still names Inter. It is now built from `--font-inter-other` and `--font-inter-latin`, which Flare sets on `<html>`.
- **Audit log.** The request event of a read that succeeded is written just after its response rather than before it. See [retention and operational limits](/admin/audit#retention-and-operational-limits).
- **Uploads.** Publishing an upload no longer reads every file the account has, and an upload whose bytes are stored now waits up to ten seconds for a database connection instead of two. Before, a burst of uploads to a large library ran out of time waiting on one another, some answered `500`, and their files were discarded.

The migration only adds indexes, which an earlier build leaves unused. Going back still follows [Rollback](#rollback).

### Embeds and link previews

This change needs no database migration and no new environment variable. After upgrading:

- **What apps are sent changes.** Flare recognizes link-preview fetchers by name instead of by the word "bot". Discord, Telegram, Slack, Facebook and Messenger, Apple Messages, and Matrix (Synapse) still get an image's bytes, so the image appears on its own. Links to other files, which showed nothing in those apps, now show a card, and so do image links on X, LinkedIn, Mastodon, and Bluesky. [Embeds and link previews](/guide/embeds) has the whole table.
- **Social preview text carries over** as the card's title and description. Empty fields, which meant Flare's own wording, read as `{{filename}} ({{size}})` and `Uploaded by {{uploader}}`. See [upgrading from social preview text](/admin/appearance#upgrading-from-social-preview-text) for the two cases where the wording differs.
- **Video previews on S3 stop expiring.** A preview posted before the upgrade still holds a signed URL that stops playing six hours after it was posted. Paste the link again to replace it.
- **Proxies and CDNs** must pass `User-Agent` through and must not cache share pages by address alone; see [keep access decisions in Flare](./reverse-proxy#keep-access-decisions-in-flare).
- **Check one link.** Paste a public image and a public video into the app you use most, or [ask for the link as its fetcher does](/guide/embeds#check-what-an-app-is-given).

Once any setting or appearance is saved on the new version, the saved appearance names the embed settings. An older image refuses that document, so settings and share pages fail to load there. As with any [rollback](#rollback), return to the old image only together with the database backup taken before upgrading.

### Next.js 16 and React 19

Flare 3.1 runs on Next.js 16 and React 19. This change adds no settings, environment variables, or database migrations, and existing sessions stay signed in.

- **Browsers.** Flare supports Chrome, Edge, and Firefox 111 or later and Safari 16.4 or later. Earlier builds also targeted browsers back to Chrome 64 and Safari 12. Ask people on older devices to update; see [Use a current browser](/guide/#a-few-things-to-know-early).
- **Source installs.** Node.js 22.13 or later is still required, because the pinned pnpm release needs it; Next.js 16 itself needs 20.9. Builds no longer copy `uploads/` into `.next/standalone`. Keep starting Flare with `pnpm start` from the project root, which reads uploads from there.
- **Image optimizer.** `/_next/image` now returns `400` for any quality other than 75. Flare's own pages only request 75.
- **Custom CSS.** The bundled Inter fonts are now `/fonts/inter/Inter-VariableFont_opsz_wght.ttf` and `/fonts/inter/Inter-Italic-VariableFont_opsz_wght.ttf`, without the comma in their old names. Update custom CSS that loads them by URL.
- **Modified builds.** `middleware.ts` is now `proxy.ts`, and `next dev` and `next build` use Turbopack. Move your changes to `middleware.ts` into `proxy.ts`. A fork that adds a webpack configuration must port it to Turbopack options or build with `next build --webpack`.

This change on its own doesn't touch the database, but the rest of 3.1 does: follow the rollback note under [Upgrading from 3.0.1 to 3.1](#upgrading-from-3-0-1-to-3-1).

### Share page layout

Flare 3.1 also lays out [share pages](/guide/sharing#what-a-share-page-shows), shared folders, and file password pages differently. There is one new appearance setting, **Show expiration**, and no new environment variable or database migration. Every link keeps working. Review these after updating:

- **Custom CSS.** A share page's markup changed: the file's name, type, size, and actions are now a header above the preview, the card has one width for every previewable type, and the page centers it. Custom CSS written against the earlier structure may no longer match. Open a public file in each [share style](/admin/appearance#sharing) you use and adjust your rules. The `data-share-style` attribute on the page and `data-flare-surface` on its card are unchanged.
- **View counts.** Opening a shared folder no longer adds a view to each image in it, because its tiles now load thumbnails instead of raw links. Totals already recorded stay as they are. See [view counts](/guide/sharing#view-counts).
- **Shared folder images.** Those tiles load the same resized previews as the library, from `/api/files/{id}/thumbnail?w=…`. A proxy or CDN rule that already lets the library load its previews covers them. If tiles show file icons instead of pictures, follow [Image thumbnails fail](./troubleshooting#image-thumbnails-fail).
- **Expiration notice.** A share page now tells visitors how long a file with a scheduled expiration has left. **Settings → Appearance → Sharing → Show expiration** turns it off; it starts on for every existing appearance.
- **Video and audio player.** Video and audio on share pages and in archive previews play in Flare's own player instead of each browser's built-in controls. Nothing needs configuring. Custom CSS that styled the `video` or `audio` elements' native controls no longer has anything to style; the player's root elements carry `data-flare-player="video"` and `data-flare-player="audio"`.
- **Files stored with a generic type.** Text and code uploaded without a type, which Flare stores as `application/octet-stream`, now open in the text viewer when their name says what they are. Nothing is rewritten in the database; the stored type is unchanged. See [what recipients can preview](/guide/sharing#what-recipients-can-preview).

Once any setting or appearance is saved on the new version, the saved appearance names the **Show expiration** setting. An older image refuses that document, so settings and share pages fail to load there. As with any [rollback](#rollback), return to the old image only together with the database backup taken before upgrading.

### Upgrading from 3.0 to 3.0.1

Flare 3.0.1 is a security release. Use the normal backup and upgrade steps above. There are no database migrations, and nobody is signed out unless you change `NEXTAUTH_SECRET`. Then work through the items that apply to your installation:

- **You started Flare with the repository's `docker-compose.yml`.** Follow [Upgrade from the earlier repository Compose file](./docker#upgrade-from-the-earlier-repository-compose-file) first. If port 5432 was reachable from outside the host, treat the database and everything in it as exposed: change the database password, replace `NEXTAUTH_SECRET` as described in [Startup logs warn about NEXTAUTH_SECRET](./troubleshooting#startup-logs-warn-about-nextauth-secret), and review accounts and roles.
- **A CDN or caching proxy sits in front of Flare.** Purge everything cached under `/api/files/` once, with a prefix or wildcard purge rather than that single URL. Earlier releases sent [protected videos as publicly cacheable](./reverse-proxy#keep-access-decisions-in-flare) and [thumbnails without the sandbox policy](#sandboxed-image-previews).
- **You use S3 storage and people you don't fully trust can upload.** In earlier releases, a chunked upload's name could make that account's data export write a file anywhere the app could write, including over its own code. Updating recreates the app container, which discards anything written outside your volumes. Search [Audit log](/admin/audit) for `..` to find uploads whose names contained path segments. If you find any, rotate `NEXTAUTH_SECRET`, the database password, and your S3 keys.
- **You gave `appearance.manage` to someone who isn't an administrator.** Review appearance changes as described in [Legacy colors and favicon](/admin/appearance#legacy-colors-and-favicon). Unsafe saved values are ignored and removed the next time settings are saved.
- **File passwords.** New passwords need at least 8 characters, and existing ones keep working until they're changed. Repeated wrong guesses now pause a file's password checks; see [Incorrect password attempts](/guide/sharing#incorrect-password-attempts).
- **Optional settings.** `FLARE_AUDIT_RETENTION_DAYS` limits how long audit events are kept, and `FLARE_CLIENT_IP_HEADER` names one header your edge sets to the client address. See [Core environment variables](./configuration#core-environment-variables).

Going back to 3.0.0 needs only the old image, because 3.0.1 doesn't change the database. It brings the fixed vulnerabilities back.

### Sandboxed image previews

Earlier builds served `/api/files/{id}/thumbnail` without the sandbox policy that raw links use. Anyone allowed to upload could store an SVG whose script ran on your Flare origin when someone opened that thumbnail URL directly, with the visitor's session. Updated builds send `Content-Security-Policy: sandbox` on every thumbnail. No data migration or setting change is needed.

Public thumbnails are sent with `Cache-Control: public, max-age=31536000, immutable`, so a copy cached before the update keeps its old headers. If people you don't fully trust can upload to your instance:

1. After deploying, purge `/api/files/*/thumbnail` from any CDN or caching proxy in front of Flare.
2. Ask administrators and moderators who reviewed untrusted uploads, for example through **View content**, to clear cached files for your Flare site in their browser. Browsers otherwise keep those copies until they expire.
3. Search [Audit log](/admin/audit) for `.svg` to find SVG uploads and the accounts that opened their previews, then review any you don't recognize.

Private and password-protected previews were sent with `private, no-store` and weren't cached.

### Upgrading from 2.1 to 3.0

Flare 3.0 adds roles, authenticator 2FA and passkeys, revocable browser sessions and login history, the audit log, archive tools, continuous library scrolling, and invite links. Use the normal backup and upgrade steps above, and stop all old application replicas before starting the new version. The official image applies the migrations automatically; source deployments run `bun x prisma migrate deploy` before starting the updated application.

Before upgrading, preserve the existing `NEXTAUTH_SECRET` and any separate email encryption key. Record the old image and take a consistent database-and-files backup. Allow a maintenance window for the [library timeline index](#file-library-timeline-index), especially on a large database.

- **Everyone signs in again.** Old browser cookies have no server-side session record. Existing accounts, passwords, SSO bindings, files, links, and integration credentials remain in place. See the [sessions and audit migration](#sessions-and-audit-log-migration).
- **Roles replace the old account type.** Everyone initially preserves ordinary personal workflows, and former administrators receive Admin. Custom dashboard clients replace `role` with `roleIds` for writes, `roles` for responses, and `roleId` for filtering. Named tokens retain their scopes and also obey their owner's current permissions. Follow [Upgrading to roles](#upgrading-to-roles).
- **New security and invite settings are conservative.** Authenticator 2FA and the passkey requirement stay off until an account enrolls or explicitly enables them. Registering a passkey alone does not block other sign-in methods. Only administrators can invite by default; existing public-registration settings remain unchanged.
- **Uploads retain their data; unfinished multipart sessions need restarting.** Sessions initialized before the [storage-provenance migration](#storage-provenance-migration) cannot complete without the new target metadata. Historical cleanup jobs with unknown targets wait for operator verification rather than deleting from an assumed destination.
- **History has an operational cost.** Audit and login history start with this feature; earlier activity is not backfilled. Login history has a 90-day window, while audit history is kept until you set [`FLARE_AUDIT_RETENTION_DAYS`](/admin/audit#retention-and-operational-limits). Include the new records and cleanup queue in backups and database capacity planning.
- **Archive limits apply independently of upload settings.** New extracted files and generated archives default to private without an upload profile. Review [supported formats, sizes, and profile choices](../guide/archives#supported-sizes-and-formats) before depending on this workflow.

After migration, sign in as an existing administrator, inspect **Admin → Roles**, and check an ordinary account's upload, share, and integration workflows. Check library date navigation, a disposable archive, and **Profile → Security → Active sessions**. Use the corresponding guides to test authenticator/passkey recovery and invites with isolated accounts before enabling them for others.

Rollback requires the recorded old image plus its matching pre-upgrade database and file backup. An older image cannot use the removed role enum's replacement schema; changing the image alone is insufficient. [Follow the restore and rollback instructions](#rollback).

### Invite links migration

Migrations `20261011010000_invites` and `20261011020000_invite_member_index` add the `Invite` table, its role join table, and an optional, indexed `User.inviteId` reference. The index keeps invite lists and account deletion from scanning every account. Normal image startup applies both; source deployments run `bun x prisma migrate deploy` before starting the updated app. It is additive: existing accounts, roles, registration settings, and integrations are unchanged, and no data backfill or new environment variable is required.

After the upgrade, **only administrators can create invite links**, because Administrator includes the new `invites.create` and `invites.manage` permissions while Everyone does not receive them. Until you save different values, Flare applies the default member limits: 5 active invites, 1 use, and a 30-day longest expiry. Review **Settings → Access → Invites** and [who can invite](/admin/users#invite-links) before announcing the feature. Test by creating a single-use invite, opening it in a private window, and creating a disposable account.

Creating an invite encrypts a copy of its token with the same key as webhook signing secrets: `FLARE_EMAIL_ENCRYPTION_KEY` or its `_FILE` equivalent, otherwise `NEXTAUTH_SECRET`, at least 32 characters. Without it, invite creation fails with a clear error while existing invites and other features keep working.

Invite tokens are part of their link's URL. Reverse proxies and access logs can record `/auth/register?invite=…` paths; treat those logs as sensitive while links are active, or exclude the query string from logging. Backups contain invite digests, encrypted copies, notes, and who joined; restoring an older backup can make links that were revoked or used up after that backup usable again. After a restore, revoke invites you no longer want in **Users → Invites**.

To roll back, use the recorded old image with its matching pre-upgrade database and file backup, as described in [Rollback](#rollback). Accounts and invites created after that backup are not in it; account for them before switching traffic.

### File library timeline index

Migration `20261006000000_file_library_timeline` adds an index on the file owner's ID, descending upload time, and file ID. The homepage uses it to read small chronological windows and aggregate calendar counts across the account. It preserves file records, links, folders, tags, sharing rules, and existing paginated API clients. No new setting, environment variable, worker, or data backfill is needed.

The official image applies this migration during normal startup. The index build reads existing file rows and can hold up writes while it runs; allow a maintenance window and additional database disk space for a large library. Take the normal backup before upgrading and check migration logs before restarting uploads. Source deployments should apply `bun x prisma migrate deploy` with their usual database configuration before starting the updated app. Test scrolling to old files, a filtered folder, and an upload after the upgrade. The index is additive, so retaining it does not change the old paginated API's behavior.

### Sessions and audit log migration

Migrations `20261006000200_instance_audit` and `20261006010000_browser_sessions` add persistent instance audit events, server-side browser-session records, and account login history. Normal image startup applies the database migration. Back up PostgreSQL first, deploy all application replicas together, and verify the new tables are present before accepting sign-ins. There is no new environment switch or background service to enable.

**Everyone must sign in again after this upgrade.** Older cookies do not identify a server-side session record and are rejected rather than silently trusted. Existing accounts, passwords, passkeys, authenticator/recovery methods, role assignments, files, and integration credentials remain in place. Named API tokens and the legacy upload credential do not become browser sessions and are not revoked by this migration. Update any custom dashboard client to handle a new sign-in prompt and the [session API](../api/activity).

Audit/login history begins when the feature runs; previous activity is not backfilled. Administrator can open **Admin → Audit log**; grant `audit.read` only to trusted reviewers who should see activity across all accounts, including private filenames. Verify a fresh sign-in appears in **Profile → Security → Active sessions**, create and sign out a second disposable browser session, and confirm that the signed-out browser is refused on its next protected request. Then create, edit, and remove a disposable file and inspect the resulting [audit events](../admin/audit).

Personal login history covers 90 days. The security worker removes older attempts and session rows whose fixed expiry is more than 90 days old in bounded batches. Revoking a session removes its access immediately on the next request; waiting for physical row cleanup is unnecessary. This cleanup does not purge audit events; audit retention is the separate setting below.

Audit records live in PostgreSQL and survive account/file deletion. They are kept indefinitely unless you set `FLARE_AUDIT_RETENTION_DAYS`, the number of days to keep; there is no purge control in the app. Installations that upgrade keep every existing event until the variable is set. After you set it and restart Flare, the first run deletes the backlog in batches of up to 500,000 events per run, a minute apart, so a large table can take several runs; deleted rows become free space for PostgreSQL to reuse, and `VACUUM FULL` or a dump and restore is only needed to return the disk to the operating system. Choose a period that covers your investigation and compliance needs, and include audit growth in database capacity planning until it is set. Backups contain this sensitive history too, so expire them under the same policy. Deleting the corresponding application object does not remove the historical metadata from the live audit table or a backup. [Retention behavior and the summary event](../admin/audit#retention-and-operational-limits) are described in the audit guide.

Restoring a database restores session revocation and audit history to its backup point. A previously revoked session whose cookie and fixed expiry are still valid can become usable again if its record is restored. After a disaster recovery, revoke affected users' sessions through **Users → Revoke sessions** and review credentials changed since the backup. A restore also loses events recorded after that snapshot unless separately preserved; the audit log is not an independent or tamper-evident archive.

Where per-object evidence is available, bulk audit recording preserves separate object events while inserting sanitized records in batches of at most 500. Count-only operations can instead produce aggregate events. Successful transactional change events are flushed after commit. If a batch fails, remaining batches are still attempted, but there is no durable queue or automatic retry for the lost events; the underlying change can already have succeeded. Batching reduces database round trips without establishing a request-time guarantee or changing retention. Events in a batch can share a database timestamp, so display order alone does not establish causality.

Audited bulk deletions lock candidate rows while rechecking and removing them, so concurrent changes to those rows may wait for the transaction to finish. This keeps per-file deletion evidence aligned with the rows actually removed.

Most audit writes are best effort. Account deletion’s per-file audit records are inserted in the deletion transaction: an audit insert failure rolls back account removal and queued cleanup rather than allowing the file evidence to be lost. Monitor application diagnostics for audit-write errors and verify events are arriving after a database outage or upgrade. Absence of an event is not proof that an operation did not occur. Direct database/storage edits and requests served by object storage or caches need separate infrastructure logs. [Review client-IP trust](./reverse-proxy#client-addresses-in-session-history) before using session metadata to investigate access.

### Two-factor authentication and passkey migration

Migration `20261004010000_account_security` adds account authenticator state, hashed one-time recovery codes, public passkey credentials, short-lived verification challenges, and shared rate-limit counters. Normal image startup applies it. Existing accounts retain their passwords, SSO bindings, roles, integrations, and content; two-factor authentication stays off and passkeys stay empty until each account enrolls. No additional environment variable is required.

Before upgrading, back up the database and preserve the existing `NEXTAUTH_SECRET`. Authenticator secrets are encrypted with a key derived from that secret, independently of `FLARE_EMAIL_ENCRYPTION_KEY`. All application replicas must share the same value. Do not rotate it during this upgrade.

Afterward, use an isolated account to test authenticator enrollment, saving recovery codes, password-plus-code sign-in, one-time recovery, and passkey registration/sign-in. Authenticator/recovery changes and passkey additions/removals end browser sessions; renaming a passkey does not. Review custom browser clients against the [security session contract](/api/security); direct password callbacks must also satisfy an enabled authenticator. Named-token scopes and upload-tool credentials retain their existing behavior.

Include the new security records in future database backups. A restore also restores both recovery-code sets' usage, the passkey requirement, and passkey registration/revocation state at the backup time; codes used or passkeys removed after that point can become usable again. Review affected credentials after disaster recovery. A test restore at localhost cannot authenticate with production-hostname passkeys. Keep a tested dedicated passkey recovery code for an account that requires passkeys, or an allowed alternative method for an account without the requirement. Do not disable second factors merely to make a restore drill easier.

Before a [hostname change](./reverse-proxy#passkeys-and-hostname-changes), ensure users with a passkey requirement have their dedicated recovery codes or explicitly turn the requirement off using a working passkey. Password plus authenticator/recovery code or SSO can be a fallback only with the requirement off. Register new passkeys on the new hostname afterward. Keep independent administrator recovery methods: there is no dashboard administrator bypass for a lost factor or a passkey requirement.

#### Required-passkey migration

Migration `20261004020000_require_passkeys` adds `User.passkeyRequired` with a **false** default and the separate `PasskeyRecoveryCode` table. It preserves existing authenticator enrollment, authenticator recovery codes, passkeys, passwords, and provider bindings. Normal startup applies the migration; no new environment variable or separate service is required. Accounts continue their existing sign-in behavior until each owner explicitly enables the requirement after a fresh passkey confirmation.

An enabled account needs its registered passkey or an unused dedicated passkey recovery code to sign in. Passwords, authenticator codes, and SSO cannot bypass the setting. Each dedicated code grants full sign-in with the account's email address, works once, and provides five minutes to repair access without turning the requirement off automatically. Keep these codes private and independent of a single device. Disabling the requirement deletes its dedicated set; enabling it again creates a new set. Password resets and administrator email/password changes preserve the requirement and both code sets; those account edits revoke existing browser sessions.

After upgrading, test activation, rejection of password/SSO fallback, passkey sign-in, one-use dedicated recovery, and an explicit disable operation on a disposable account. Verify both local and SSO-only recovery if your instance supports both. Backups must include the flag and dedicated code usage alongside existing credentials; restoring an old backup can restore an old requirement value and previously consumed recovery codes. An older image does not enforce this new requirement: plan rollback with the matching database backup and account owners rather than assuming that swapping only the image preserves the policy.

#### Authentication rate-limit cleanup

Each running application process checks for old authentication rate-limit counters every **60 seconds**, removing at most **1,000** records whose reset time is more than **24 hours** old per run. Database row locks let replicas clean different records without waiting on each other, and a process does not overlap its own cleanup runs. A failed cleanup is retried on the next interval. Keep at least one application process running; no separate worker service or setting is required.

Cleanup runs independently of sign-in requests. An expired counter no longer blocks authentication even if its row is waiting for cleanup; the normal 15-minute limits remain unchanged. This cleanup does not remove authenticators, recovery codes, passkeys, or active limit counters.

### Upgrading to roles

The role migration replaces the `User.role` enum with roles and account assignments. Every account inherits **Everyone**, whose initial permissions preserve existing personal workflows. Every former `ADMIN` account receives the new **Admin** role with all permissions. The first account on a fresh instance receives that role automatically. Existing files, SSO bindings, integrations, and account data are preserved.

1. Back up the database and files before applying the migration; role assignments and Everyone permissions are database state and must be included in future backups.
2. Let the normal image startup run migrations. Do not manually replace `ADMIN`/`USER` values or use `prisma db push` as a migration substitute.
3. Sign in with an existing administrator and open **Admin → Roles**. Confirm Everyone and Admin exist and trusted administrators hold the Admin role.
4. Test a former non-administrator account: uploading, library access, links, and integrations should retain their previous personal capabilities.
5. Review Everyone before tightening access. Removing a grant affects existing accounts, future registrations, SSO provisioned accounts, and credentials owned by those accounts unless another role restores it.
6. Check custom dashboard clients for the removed scalar `role` field/filter. Use `roleIds` for account writes, `roles` for responses, and `roleId` for filtering. The named-token scope names and supported paths are unchanged; tokens additionally obey their owner's current permissions.
7. Test a delegated role with an isolated account and verify both its intended actions and denied actions. Keep a working local administrator recovery account.

No new environment variables are required. [Roles and permissions](/admin/roles) covers hierarchy, additive grants, safe delegation, and the last-accessible-administrator safeguard. [Session contracts](/api/roles) describe the account DTO changes. An old app image expects the removed enum; rollback requires its matching pre-migration backup, not just a different image tag.

### Durable account-cleanup migration

Migration `20260926020000_durable_account_cleanup` adds the `StorageDeletion` table. Normal image startup applies it. No new environment variable, separate worker service, or manual backfill is required. Each application process starts the worker; database leases coordinate its work across replicas.

When someone deletes files with a folder or tag, the same queue handles the stored objects. The files disappear from the library and quota immediately on commit. Physical cleanup can take longer. Historical files without a known storage target require operator verification as described below. No new migration or setting is needed.

Whole-account deletions committed after this migration preserve cleanup jobs independently of the deleted account and file rows. Earlier deleted accounts have no remaining records from which this migration can reconstruct every orphaned object, so it does not retrospectively repair earlier cleanup failures. Reconcile those against storage records and backups separately. Include the queue in database backups and read the [restore precautions](#restore-into-a-separate-environment) before starting a copied database.

### Storage-provenance migration

Migration `20260926030000_storage_provenance` adds each file's recorded storage target, the avatar's stored path/target, and the `StorageDeletion.writePending` flag used to protect unfinished avatar writes. New uploads retain the nonsecret identity of the provider that actually wrote their bytes, so later account cleanup does not guess from the instance's current storage selection.

Before upgrading, stop all old application processes and take a consistent database-and-storage backup. Existing file records have no trustworthy upload-time storage history, so the migration leaves their new target field unset. It also marks existing cleanup jobs **unknown**, clears their active leases, and preserves their former provider/target only as diagnostic hints. Those deletion-time values cannot prove where an earlier upload was stored.

Chunk uploads started before this migration do not have the required target metadata. Their later part or completion requests return `409`; ask users and integrations to initialize fresh uploads and resend those files. Completed files keep their existing records.

After starting the upgraded app, inspect [pending cleanup](#inspect-pending-cleanup). Unknown-target jobs retain the object path and former owner ID but do not delete bytes until an operator verifies and assigns the original target. New uploads record their targets automatically; upgrading does not move files, reconstruct lost storage history, or repair objects left by older deletions. Keep configuration history, storage inventories, and backups available for reconciliation.

### Upgrading from 2.0 to 2.1

Use the normal backup and upgrade steps above. The image applies the new folder and tag database migrations on startup. Existing files stay available in **All files**; upgrading does not move them into folders or publish collections.

The dependency refresh retains Next.js 15, React 18, Prisma 6, and Tailwind 3. It does not introduce new instance settings or environment variables. Source builds use Node.js 24 and the pnpm version declared in `package.json`; see [dependency maintenance](/contributing#dependency-maintenance) for the separate application and documentation checks.

- [Folders](/guide/folders) and [tags](/guide/tags) are optional ways to organize your library. Folders start unshared, and tags stay private to your account. A shared folder lists only its direct public files; it does not publish private files or subfolders.
- **Copy link** now always copies the plain share-page URL. The old **Copy format** preference has been removed. Upload responses use that same URL for `url`, `pageUrl`, and `copyText`; clients that need raw bytes or direct downloads should use `rawUrl` or `downloadUrl` explicitly. Review custom clients that relied on Markdown or HTML in `copyText`.
- Changing your URL ID now updates public file URLs while preserving the storage paths used to read, download, and delete existing files. Links using the previous ID may stop working; copy the current link again. The fix does not automatically repair files affected by an earlier failed change. Restore those files from a matching backup if needed.
- Screenshot tools can be configured directly from **Profile → Uploads → Screenshot tools**. [macOS setup with iTake](/guide/screenshot-tools#itake-on-macos) is available alongside the existing tools.

After updating, test a new upload, a copied link, an existing download, and any screenshot-tool integration you use. Review a shared folder while signed out before distributing its link.

### Rollback

An older image may not understand a newer database schema. Do not assume changing an image tag reverses migrations. The dependable rollback is the recorded old image **plus its matching pre-upgrade database and file backup** in a clean restore environment. Account for new uploads and account changes made since that backup before switching traffic.

### PostgreSQL upgrades

Upgrade PostgreSQL separately from Flare. Keeping `postgres:16-alpine` within PostgreSQL 16 is different from changing the database major version. A new major image cannot simply reuse an old major's data directory. Use a planned logical dump/restore or the PostgreSQL-supported upgrade procedure, and test with an isolated restored instance first. Keep database storage private and monitor its own health and disk use.

## Secrets and key rotation

Flare encrypts saved SMTP passwords, token-bearing mail payloads, webhook signing secrets, and copies of invite tokens. The active encryption key for those values is `FLARE_EMAIL_ENCRYPTION_KEY` or its `_FILE` equivalent, otherwise `NEXTAUTH_SECRET`. Invite links are looked up by a digest, so they keep working after a key change, but their creators can no longer copy them again; send new invites if needed.

Preserve the same effective key during recreation and restores. Introducing a dedicated key that differs from the previous fallback is a key change too. Setting a new key does not automatically re-encrypt database values.

For planned encryption rotation, pause email and webhooks, handle or cancel queued work, and retain a recovery copy of the old key. After changing the key, re-enter SMTP credentials and recreate webhooks with newly shared receiver secrets; issue fresh account links as needed. Existing encrypted webhook secrets cannot be recovered using the new key. A dedicated email key separates email/webhook encryption from session-secret rotation. Authenticator secrets still depend on `NEXTAUTH_SECRET`: changing it without an authenticated re-enrollment or a separately implemented migration makes existing authenticators unreadable. Preserve the old secret. Flare does not provide automatic authenticator key rotation: a planned change requires users to disable their authenticators while the old key is active, then enroll again after rotation, or a separately reviewed data migration. Keep tested alternative administrator access throughout that process. If a key was lost unexpectedly, use a registered passkey or the recovery method permitted by the account: password plus an authenticator recovery code when the passkey requirement is off, or a dedicated passkey recovery code when it is on. Recovery hashes remain usable without decrypting the old authenticator. Use the five-minute proof window after an eligible recovery sign-in to disable the unreadable authenticator and arrange re-enrollment; the last matching recovery code is sufficient to begin that repair.

For an email lockout, `FLARE_EMAIL_ENABLED=false` disables sending and local verification enforcement. It does not repair encryption, change passwords, disable two-factor authentication or SSO, remove passkeys, turn off a passkey requirement, or restore webhook secrets. Use the [email recovery workflow](/admin/email#recover-from-an-email-lockout).

## Account storage cleanup

Deleting an account from Profile or Users commits account removal and durable cleanup jobs together, using the objects' recorded storage locations rather than the current instance backend. The worker performs storage I/O only after that commit. Rejected deletions, including the last-administrator safeguard, leave the account and bytes intact. This queue covers **whole-account deletion**, avatar replacement, removal, or failed publication, and [data export](/guide/account#export-your-data) ZIPs that are replaced, cancelled, or expire; individual file or moderation deletion does not use it.

Large libraries are copied into the queue directly by PostgreSQL in bulk, and their per-file `file.delete` audit events are written the same way, in the same transaction. Account deletion has a **120-second database transaction budget**; other account mutations keep their normal limits. This is an upper bound, not a promised completion time. If the request times out, check whether the account still exists before retrying. A failed transaction rolls back both account removal and the queued work.

The worker polls every **5 seconds** and allows **4 active jobs globally** across app processes. A claimed job has a **2-minute lease**, renewed every **30 seconds**; an expired lease can be claimed after a process stops. A missing object counts as success. Except for unknown storage targets, failures retry after **30 seconds**, doubling up to **1 hour** between attempts, with no retry limit. Successful jobs are removed; pending jobs survive restarts. Keep at least one application process running to make progress.

**When storage stops answering.** A try that hasn't found the storage and deleted the object within **90 seconds** counts as a failure, so a hung volume or bucket can't hold up later jobs. A job is given up after **2 minutes** in all, however late its database or storage answers: it starts no further renewal or delete, so its lease runs out and any process claims it again; a claim that takes over **30 seconds** is given up for that poll the same way. A try given up on before it sent its delete never sends it; on S3 the request it did send is cancelled. A local delete can't be cancelled, so each process runs **one** local delete at a time, and a job that can't start within **5 seconds** gives its claim back to be retried. A job stuck on hung storage doesn't hold up the next poll, so slots other jobs give back are used again within seconds, though older local jobs are still claimed first, so cleanup on other storage can be delayed while the volume is down. Within one app process, cleanup never sends a delete for an object while another for it is unanswered, even from two jobs at once, and holds at most one file system thread on a hung volume; the limit of 4 jobs is the only one shared across processes, so two replicas can each send a delete for the same object, which is harmless (see [data exports](/hosting/storage#data-exports) for exports). Jobs waiting behind unanswered deletes show **Storage has not answered earlier deletes** as their last error. Deleting a file from the app itself waits for storage as before.

Jobs record the path, former owner ID, provider, and nonsecret storage identity captured when the object was written. They do not store a copy of storage credentials:

- Local jobs always use the local filesystem, even if the instance now uses S3. Keep the original uploads volume mounted until its cleanup is complete.
- S3 jobs use fresh saved credentials only when the saved **bucket, region, endpoint, and path-style setting** match the recorded target. Changing credentials for that same target permits subsequent retries. Changing its identity leaves the job pending; cleanup never falls back to local storage or deletes the same key in another bucket. Matching saved S3 settings can process jobs even when the active provider is local.
- When the recorded target is missing, invalid, or inconsistent with the provider, the worker records `storage.delete_failed` and marks the job `blocked` with **Storage provenance is unknown**. Existing jobs stop retrying on their next attempt after upgrade. The path and owner ID remain available for [operator repair](#resolve-an-unknown-storage-target). Restoring current S3 settings does not resolve missing history, and a file path alone is not evidence of which backend stored it.
- Uploaded avatars retain their app-owned path and provider independently of the displayed profile image URL. The exact legacy `/avatars/{accountId}.jpg` path is known local storage. Older `/api/avatars/{accountId}.jpg` or public URLs ending in the account's own avatar key retain that key as unknown provenance for review. Arbitrary external URLs never determine a backend or authorize deleting a different account's object.

### Inspect pending cleanup

There is no dashboard cleanup queue or manual retry button. With the documented Compose deployment, inspect it using read-only SQL:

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

Jobs whose `ownerId` is `instance` delete favicons an administrator replaced or removed under **Settings → Appearance → Favicon**; they belong to no account. When Flare can't tell whether a replaced favicon was stored by an earlier version, for example because storage didn't answer, it queues both `uploads/favicons/<version>.png` and `uploads/favicon.png`; the job for whichever is missing completes without deleting anything.

An empty queue means all recorded jobs completed; it does not certify erasure from backups, S3 object versions, external caches, or storage left by older deletions. Flare has no account undelete operation: recovery needs a consistent pre-deletion database and file backup. A copied database can itself resume pending deletions, so follow the isolation precautions above.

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

Each scheduled [file expiration](/guide/uploading#set-an-expiration) is a row in the `Event` table. Every application process checks for due rows every **5 seconds** and claims up to 10 at a time with a conditional database update, so two processes never apply the same expiration. A claim that hasn't finished after **5 minutes**, for example because its process stopped, is claimed again, and failure recording checks the active claim timestamp so a stalled worker whose lease expired cannot overwrite a replacement worker's claim. A failed attempt is retried **1, 5 and 30 minutes** later. If the last retry fails too, the row is marked `FAILED` and the file keeps its state until its owner schedules the expiration again. Completed and failed rows are deleted **30 days** after they finish. Pending rows survive restarts, so restoring a backup restores them too.

Upgrading needs no migration or new setting. Rows that earlier versions wrote, including the older `file.expired` type, are applied normally. The `EventHandler` table is no longer read or written, so startup no longer records `event_handler.upsert` audit events; leave the table in place. Inspect expiry jobs with read-only SQL:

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
| [Rate-limit and login-history cleanup](#authentication-rate-limit-cleanup)                                     | Every 60 seconds                                                               | `security-cleanup` |
| [Audit retention](../admin/audit#retention-and-operational-limits), only with `FLARE_AUDIT_RETENTION_DAYS` set | 1 minute after start, then hourly                                              | `audit-retention`  |
| [Account storage cleanup](#account-storage-cleanup)                                                            | Every 5 seconds                                                                | `storage-cleanup`  |
| [File expiry](#file-expiry-jobs)                                                                               | Every 5 seconds                                                                | `file-expiry`      |
| [Data exports](storage#data-exports), building ZIPs                                                            | 1 second after start, then every 5 seconds; at once when someone starts one    | `data-exports`     |
| [Data export expiry](storage#data-exports)                                                                     | 5 seconds after start, then every 60 seconds                                   | `data-exports`     |
| [Email delivery](../admin/email#limits-and-delivery-history)                                                   | Every 5 seconds                                                                | `email`            |
| [Webhook delivery](../api/webhooks#retries-and-delivery-states)                                                | Every 5 seconds                                                                | `integrations`     |
| [Automatic-tag retries after OCR](../guide/tags#keep-manual-control)                                           | Every 15 seconds                                                               | `ocr`              |
| [Search indexing](../admin/#index-existing-files): visual search, and OCR for existing files                   | 5 seconds after start, then every 15 seconds; without a pause while files wait | `visual-search`    |
| [Transfer URL](../api/mcp#transfer-urls) and [agent sign-in](#agent-sign-in) cleanup for the MCP server        | Every 15 minutes                                                               | `mcp-transfers`    |
| Memory check, production only                                                                                  | Every 60 seconds                                                               | `startup`          |

Apart from audit retention, search indexing and data exports, a worker's first run comes one interval after the process starts. A process never overlaps a worker's runs: periodic ticks that come due while the previous run is still working are skipped, while explicit wakeups and backlog continuations arriving during an active run are preserved and start immediately once the current run finishes. Storage cleanup is the exception: its jobs keep running while the next poll claims more, within the limit of 4 active jobs. A failed run logs one warning, such as `Email worker could not process mail; it will retry on the next poll.`, without the underlying error, which can contain credentials, query parameters or message contents. The next run tries again. While a process's heap is above 1 GiB, the memory check logs `High memory usage detected` with heap and external memory in MB.

Each worker starts on its own, so one that fails to start can't keep the others from starting. The `startup` component logs `Startup tasks failed` with the task's name and continues. In earlier versions, the first failure skipped every task after it. A database error while file expiry started, for example, kept webhooks and OCR-tag retries from running in that process until it restarted, and email delivery until an administrator saved email settings or retried a message.

## Monitoring and routine checks

| Signal                                | Why it matters                                                                                                                   |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `/api/health` responds                | Web process liveness only; the endpoint does not query PostgreSQL, storage, or SMTP                                              |
| Disk free space and inodes            | Local uploads, temporary files, database, and logs can fill disk independently                                                   |
| Memory and CPU                        | Large uploads, [OCR](../admin/#background-image-ocr) and [visual search](../admin/#visual-search) indexing increase resource use |
| Database reachability and connections | Authentication, settings, file records, and durable jobs rely on PostgreSQL                                                      |
| Pending account-cleanup jobs          | Storage failures can outlive the deleted account; inspect retries and the recorded target                                        |
| Failed file-expiry jobs               | A failed expiration leaves the file public or stored until its owner schedules it again                                          |
| Failed email/webhook deliveries       | A running web service can still fail external delivery                                                                           |
| A periodic upload/download check      | Tests the database-and-storage path together                                                                                     |
| Backup age and restore result         | Confirms recovery is practical                                                                                                   |

Use `docker compose logs --tail=100 flare` for app diagnostics and `docker compose logs --tail=100 db` for database startup issues. Set `LOG_LEVEL=debug` temporarily when investigating a reproducible problem, then restore your usual level. Review logs before sharing them externally.

Do not remove files directly from the uploads directory as routine cleanup; that leaves database records and usage accounting behind. Use Flare's file/account controls or restore tools that keep both sides consistent. `docker compose down` preserves named volumes, but **`docker compose down -v` deletes them**.
