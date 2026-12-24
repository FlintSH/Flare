---
description: Deploy Flare with persistent PostgreSQL and uploads using Docker Compose, with a path to HTTPS and repeatable upgrades.
---

# Deploy with Docker

This guide creates one Flare container and one PostgreSQL container. The app listens on your server's loopback address, PostgreSQL stays inside the Compose network, and both data stores use persistent named volumes.

You need Docker Engine with the Compose plugin, a terminal, and enough disk for your files and database. Run `docker compose version` to confirm Compose is available.

## 1. Create a deployment directory

```sh
mkdir flare
cd flare
umask 077
```

Generate two different secrets:

```sh
openssl rand -hex 32
openssl rand -hex 32
```

Save a `.env` file in this directory. Replace both placeholders with the generated values. Hexadecimal passwords work directly in the database URL; other passwords may require URL encoding.

```dotenv
POSTGRES_PASSWORD=REPLACE_WITH_FIRST_GENERATED_VALUE
NEXTAUTH_SECRET=REPLACE_WITH_SECOND_GENERATED_VALUE
NEXTAUTH_URL=http://localhost:3000
FLARE_IMAGE=flintsh/flare:latest
```

`latest` follows the stable release. For a repeatable production deployment, use the version tag you have chosen from the [Flare releases](https://github.com/FlintSH/Flare/releases), or pin the pulled image digest as described below. `ghcr.io/flintsh/flare` is the alternative official registry. Official builds cover AMD64 and ARM64.

## 2. Add Compose

Create `compose.yaml`:

```yaml
name: flare

services:
  db:
    image: postgres:16-alpine
    restart: unless-stopped
    environment:
      POSTGRES_USER: flare
      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD:?Set POSTGRES_PASSWORD in .env}
      POSTGRES_DB: flare
    volumes:
      - postgres_data:/var/lib/postgresql/data
    healthcheck:
      test: ['CMD-SHELL', 'pg_isready -U flare -d flare']
      interval: 10s
      timeout: 5s
      retries: 10

  flare:
    image: ${FLARE_IMAGE:-flintsh/flare:latest}
    restart: unless-stopped
    ports:
      - '127.0.0.1:3000:3000'
    environment:
      DATABASE_URL: postgresql://flare:${POSTGRES_PASSWORD:?Set POSTGRES_PASSWORD in .env}@db:5432/flare?schema=public
      NEXTAUTH_SECRET: ${NEXTAUTH_SECRET:?Set NEXTAUTH_SECRET in .env}
      NEXTAUTH_URL: ${NEXTAUTH_URL:?Set NEXTAUTH_URL in .env}
    volumes:
      - uploads:/app/uploads
    depends_on:
      db:
        condition: service_healthy

volumes:
  postgres_data:
  uploads:
```

Compose waits for the database health check before starting Flare. Flare's entrypoint also waits for the database, applies the migrations in `/app/prisma/migrations`, stores the default settings, hashes file passwords left from the first releases, and starts `/app/dist/server/index.mjs` directly with Bun via `Bun.serve` (serving the Hono server, API routes, server-rendered share pages, and Vite-built frontend assets from `/app/dist/client`). One program, `/app/dist/server/prepare.mjs`, does everything before the server and installs or downloads nothing. It keeps Prisma's own history table and takes Prisma's own lock while it migrates, so several containers can start at once: one migrates, and the others wait up to 10 seconds for it. It retries only the connection, 60 times at 2-second intervals; the migration step creates the database named in `DATABASE_URL` if the server doesn't have it yet. A `DATABASE_URL` that Flare can't read stops the start at once. If any step fails, the container exits before starting Flare, and its log ends with that step's error. One file password that can't be hashed doesn't stop the start: the log names the file, and its password won't open it until a later start hashes it or its owner sets a new one. Moving from a Node.js image, 3.2.0 or earlier, keeps the `nextjs:nodejs` (UID/GID `1001:1001`) `/app/uploads` ownership, environment variables, and browser sessions, and the entrypoint applies the new migrations itself; read [Upgrading from 3.2.0 to 3.2.1](./maintenance#upgrading-from-3-2-0-to-3-2-1) before switching, because going back needs your backup. The image keeps `/app/server.js` as a symlink to `/app/dist/server/index.mjs` (and includes Bun's `node` compatibility shim) so custom startup overrides that still point there continue to work. [Docker documents the dependency behavior](https://docs.docker.com/compose/how-tos/startup-order/).

## 3. Start Flare

```sh
docker compose config --quiet
docker compose pull
docker compose up -d
docker compose ps
docker compose logs --tail=100 flare
```

Wait for initialization to finish, then open `http://localhost:3000/setup`. If Docker runs on a remote machine, use an SSH tunnel from your computer:

```sh
ssh -L 3000:127.0.0.1:3000 your-user@your-server
```

Keep the tunnel open and use `http://localhost:3000` in your local browser. The initial account becomes the administrator. Complete [the setup walkthrough](/admin/setup), then upload a small test file.

::: tip Keep the deployment directory
The `.env` and Compose files describe your deployment, while Docker volumes hold the data. Keep the configuration in your backup plan. Do not commit `.env` to a public repository.
:::

## 4. Add your public domain

Follow [HTTPS and reverse proxies](/hosting/reverse-proxy). Update `.env` to your final origin:

```dotenv
NEXTAUTH_URL=https://files.example.com
```

Apply the environment change:

```sh
docker compose up -d flare
```

Environment changes require container recreation; `docker compose restart` alone retains the old environment. Test sign-in, generated upload-tool configuration, share links, and an upload at the public address.

The loopback binding is suitable for a reverse proxy running directly on the host. A proxy running in another container needs to join the Compose network and connect to `flare:3000`, rather than its own `127.0.0.1`.

## Stop or replace the container

`docker stop`, `docker compose stop`, `docker compose down`, and `docker compose up -d` when it replaces the container send Flare `SIGTERM`. Flare stops accepting connections, finishes the requests in progress, and exits with status 0. An upload in progress arrives in full and is saved. A download in progress arrives in full too: Flare exits only once each client has received everything and closed its connection, or once 5 seconds pass without progress on any connection, as when a client stops reading. Through the loopback binding, Docker's own proxy relays each connection and stops with the container, so a client reading slower than about 1 MiB/s can still miss up to its last 2 MiB; a proxy container on the Compose network connects to Flare directly. Docker waits 10 seconds, then kills the container (status 137), which cuts whatever is still transferring. To give transfers a minute, add a grace period to the `flare` service in `compose.yaml`, or run `docker stop -t 60` instead:

```yaml
services:
  flare:
    stop_grace_period: 1m
```

A longer grace period can also lengthen an upgrade's downtime: the old container refuses new connections while it finishes, and Compose starts the new one only after the old one exits. A stop that arrives while the container is still starting ends it with status 143: at once while it waits for the database, and after the migration it is applying otherwise. The next start applies the rest. If that migration outlasts the stop timeout, Docker kills the container with status 137, and the next start needs you to [say what became of the migration](./troubleshooting#the-container-never-becomes-healthy).

## Pin your application image

After pulling the release you intend to run:

```sh
docker image inspect flintsh/flare:latest --format '{{index .RepoDigests 0}}'
```

Put the returned `flintsh/flare@sha256:…` value in `FLARE_IMAGE`. A version tag identifies a release; a digest fixes the exact image contents. Record the installed version and digest with each backup.

The `rolling` tag tracks development prereleases. For a pinned prerelease, release workflows publish `rolling-<short-commit>` tags. Read the release notes and take a backup before moving between channels. Setting a release metadata environment variable does not install a different release.

## Existing PostgreSQL or bind mounts

To use an existing database, remove the `db` service and `depends_on`, and set `DATABASE_URL` to that database. It must run PostgreSQL 13 or later. The account needs privileges to create and migrate Flare's schema. Keep the database reachable privately and apply your database provider's TLS requirements with the [`DATABASE_URL` options](./configuration#database-connections) Flare reads; the same section shows how many connections each Flare process needs. Flare uses PostgreSQL; SQLite and MySQL are not alternative backends.

To store local files in a directory you manage, replace `uploads:/app/uploads` with `./uploads:/app/uploads`. The image prepares this directory and runs Flare as UID/GID `1001`. Its entrypoint starts as root to fix upload ownership when `/app/uploads` is not already owned by `1001:1001` (avoiding a recursive ownership walk on large existing volumes on every restart) before switching users. To run it as another user, with `user:` in Compose or `runAsUser` in Kubernetes, mount folders that this user can write to at `/app/uploads` and `/app/tmp`; the container then changes no ownership, and its log names a folder it can't write to. Network filesystems with root squashing or restrictive ownership need corresponding host-side permissions.

### Run without root

The container starts as root only to hand `/app/uploads` and `/app/tmp` to user `1001`. When they already belong to that user, Flare needs no root, no capabilities, and no writable root file system. Add this to the `flare` service:

```yaml
user: '1001:1001'
read_only: true
cap_drop: [ALL]
security_opt: ['no-new-privileges:true']
tmpfs:
  - /tmp
  - /app/tmp:uid=1001,gid=1001
```

A named volume at `/app/uploads` already has the right owner; give a directory of your own to that user first with `sudo chown -R 1001:1001 ./uploads`. Uploads in progress wait in `/app/tmp`, and archives are unpacked in `/tmp`. `tmpfs` keeps both in memory, so mount volumes there instead when people send files larger than the machine can spare.

## Build or run from source

For a custom image, clone the project and build its supplied Dockerfile:

```sh
git clone https://github.com/FlintSH/Flare.git
cd Flare
docker build -t flare:local .
```

Use `flare:local` as `FLARE_IMAGE` in your deployment. The build takes two to three minutes on four cores, most of it to compile ffmpeg, and needs Docker 25 or later and internet access for packages from npm, Debian, and GitHub. The handbook, screenshots, CI files, and tests are left out of the build context, so a build needs none of them. To identify a custom rolling build in Settings:

```sh
docker build \
  --build-arg FLARE_RELEASE_CHANNEL=rolling \
  --build-arg FLARE_COMMIT_SHA="$(git rev-parse HEAD)" \
  -t flare:local .
```

For a source checkout outside Docker, use Bun 1.5 or later (CI and the official image use Bun `1.5.0` on `oven/bun:1.5.0-slim`). Supply `DATABASE_URL`, `NEXTAUTH_URL`, and `NEXTAUTH_SECRET` to the shell/process manager, then:

```sh
bun install --frozen-lockfile
bun server/prepare.ts
bun run build
bun run start
```

`bun server/prepare.ts` readies the database, as the image does when it starts: it waits up to two minutes for PostgreSQL, applies the migrations, stores the default settings, and hashes file passwords left from the first releases. Run it again after every update. Up to 3.2.2 this took `bun x prisma migrate deploy`, `scripts/migrate-config.js`, and `scripts/hash-file-passwords.js`; the two scripts are gone from the source.

Install ffmpeg too, for example with `apt install ffmpeg`, so video cards and link previews show a frame from the video. Flare runs `ffmpeg` from the `PATH`, or the program named by [`FLARE_FFMPEG_PATH`](./configuration#core-environment-variables). Without it Flare still starts and plays videos; their cards keep a video icon and their link previews show a generic picture, and the log says `Video thumbnails are off` once. The official image includes ffmpeg.

Each command exits with a non-zero status when it fails, so stop there and fix the reported error before running the next one. `bun run start` runs `bun dist/server/index.mjs` (using native `Bun.serve`), needs a completed `bun run build`, and requires an always-running process manager. It listens on `PORT` (3000) on every IPv4 and IPv6 address; to accept only local connections, for a proxy on the same machine, set [`FLARE_LISTEN_HOST`](./configuration#container-and-framework-variables)`=127.0.0.1`. An IP address in `HOSTNAME` does the same, but a name there is ignored, because some login shells set it to the machine's name. If another program already holds the port, on IPv4 or IPv6, Flare logs `Failed to start Flare server` with `Is port 3000 in use?` and exits with status 1. On `SIGTERM` or `SIGINT`, Flare stops accepting connections, lets every request in flight finish, however long its upload or download takes, and exits with status 0. Your process manager decides how long it waits before killing the process, such as systemd's `TimeoutStopSec`, 90 seconds by default. A second signal stops Flare at once. Run from the project root with writable `uploads` and `tmp` directories; `bun run start` reads both from there. Builds write only `dist/client/` and `dist/server/` and never copy `uploads`. Supply production environment variables directly to the process manager or shell. For development use `bun run dev` after setting up the database; it runs the Bun Hono server and proxies Vite dev assets and HMR on port 3000.

### What the image contains

The Dockerfile makes each part of the image in a stage of its own and copies them into an empty image, one layer each:

| Part            | What it is                                                                                                                                                                                  |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Flare           | `/app/dist`: the server with nearly every npm package bundled into it, and the browser app with its scripts and styles stored compressed. `/app/public` and the migrations in `/app/prisma` |
| Native packages | `sharp` with libvips, `onnxruntime-node` with ONNX Runtime's library for CPUs, and Prisma's query engine, in `/app/node_modules`                                                            |
| Bun             | Bun's runtime with every language and time zone, without its package manager, bundler, and test runner                                                                                      |
| ffmpeg          | Compiled from Debian's source package with every video decoder and the containers Flare opens, for [video thumbnails](/guide/library)                                                       |
| Debian          | The libraries these programs load, certificate authorities, time zones, and bash with the usual small tools, from Debian 13                                                                 |

These commands work in the container, for example with `docker compose exec flare`:

| Command                                | What it does here                                                                                                                                 |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bash`                                 | Debian's bash                                                                                                                                     |
| `sh`, `ls`, `grep`, `vi`, `wget`, …    | BusyBox's small versions of about 160 tools. They lack some options, and `ls` prints `?` for letters outside ASCII                                |
| `curl`                                 | HTTP and HTTPS only                                                                                                                               |
| `ffmpeg`                               | Reads videos and writes PNG or raw frames. It has no audio and no video encoders                                                                  |
| `bun FILE`, `node FILE`, `bun -e CODE` | Runs a script with Bun. Options for Bun go into the `BUN_OPTIONS` variable. Other Bun commands, such as `bun add`, end with an error that says so |
| `bun x prisma`                         | `migrate status`, `migrate deploy`, `migrate resolve`, and `db execute`, without network access                                                   |
| `healthcheck`                          | The image's health check, which asks `/api/health` where Flare listens                                                                            |

`bun /app/server.js`, `node /app/server.js`, and `bun start` start Flare without preparing the database. The image has no `openssl`, `git`, `npm`, or package manager; generate secrets with `openssl` on the host. Security scanners such as Trivy find the npm packages in the server's bundle, and the Debian packages that the libraries, ffmpeg, and curl come from. `/app/dist/server/licenses.txt` has the licences of the bundled packages.

### Install Debian packages in your own image

The image has no package manager. Copy Debian over it first, then `apt-get` works as in any Debian image:

```dockerfile
FROM flintsh/flare:latest
COPY --from=debian:trixie-slim / /
RUN apt-get update && \
    apt-get install -y --no-install-recommends jq && \
    rm -rf /var/lib/apt/lists/*
```

That adds about 30 MB to download and 90 MB on disk before your own packages. Flare's `ffmpeg` and `curl` stay as they are until you install Debian's. `update-ca-certificates`, for a certificate authority of your own, comes with the `ca-certificates` package. For Bun's own commands, such as `bun add`, copy the whole Bun back with `COPY --from=oven/bun:1.5.0-slim /usr/local/bin/bun /usr/local/bin/bun`.

### Use the repository's Compose file

The checkout's `docker-compose.yml` builds Flare from that source and starts PostgreSQL with the same protections as the example above: it reads its secrets from `.env` and refuses to start without them, PostgreSQL has no published port, and the app is published on `127.0.0.1:3000` only.

Generate two different values with `openssl rand -hex 32`, then save `.env` in the checkout directory. If you already keep a `.env` there for `bun run dev`, add these keys to it instead of replacing it.

```dotenv
POSTGRES_PASSWORD=REPLACE_WITH_FIRST_GENERATED_VALUE
NEXTAUTH_SECRET=REPLACE_WITH_SECOND_GENERATED_VALUE
NEXTAUTH_URL=http://localhost:3000
```

```sh
docker compose config --quiet
docker compose up -d --build
docker compose ps
docker compose logs --tail=100 app
```

This file names its services `app` and `postgres`, where the rest of this handbook uses `flare` and `db`. Substitute the names in maintenance commands, for example `docker compose exec -T postgres pg_dump -U flare -d flare -Fc`. Its volume names start with the Compose project name, which is the checkout directory's name unless you set one: a `Flare` directory gives `flare_uploads` and `flare_postgres_data`. `docker volume ls` shows yours.

For remote access, follow [HTTPS and reverse proxies](/hosting/reverse-proxy) with a proxy on this host (it reaches `127.0.0.1:3000`), or attach a proxy container to the Compose network and point it at `app:3000`. Publishing port 3000 on every interface lets clients skip the proxy and send their own forwarded-IP headers, which Flare uses for rate limits.

### Upgrade from the earlier repository Compose file

Earlier versions of `docker-compose.yml` published PostgreSQL on port 5432 of every host interface with the password `flarepassword`, published the app on every interface, and set `NEXTAUTH_SECRET=your-secret-key-here`. That password and secret are public in this repository. The current file keeps the same service and volume names, so your data carries over, but it needs a `.env` file first.

1. [Make a backup](/hosting/maintenance#make-a-consistent-local-backup) with these substitutions: the services `app` and `postgres`, your uploads volume from `docker volume ls` (for example `flare_uploads`), and `docker-compose.yml` in place of `compose.yaml .env`, since `.env` does not exist yet.
2. Create `.env` next to `docker-compose.yml`:

   ```dotenv
   POSTGRES_PASSWORD=flarepassword
   NEXTAUTH_SECRET=REPLACE_WITH_GENERATED_VALUE
   NEXTAUTH_URL=http://localhost:3000
   ```

   - `POSTGRES_PASSWORD` must match the password stored in your existing database volume. PostgreSQL applies it only when it initializes an empty data directory, so use the value your old file had (`flarepassword` unless you edited it). Step 5 changes it.
   - If your old file still had `your-secret-key-here`, generate a new `NEXTAUTH_SECRET` with `openssl rand -hex 32`. That example value is 20 characters, below the 32 Flare requires for encryption, so no authenticator, saved SMTP password, webhook secret, or invite link was encrypted with it. Replacing it signs everyone out once. If you had set your own secret, keep it: changing a secret in use makes enrolled authenticators unreadable. See [secrets and key rotation](/hosting/maintenance#secrets-and-key-rotation).
   - Set `NEXTAUTH_URL` to the public origin you already use.

3. Update the checkout (`git pull`; resolve any local edits you made to `docker-compose.yml`), then start it:

   ```sh
   docker compose config --quiet
   docker compose up -d --build
   docker compose ps
   ```

   Run it from the same directory as before, and do not add a top-level `name:` or rename the services. The project name prefixes the volume names, so a different one starts with empty volumes. `docker compose ps` should list the app as `127.0.0.1:3000->3000/tcp` and PostgreSQL with no host port.

4. Sign in again and confirm your files and settings are present.
5. Replace the database password, which was public while the port was published. Generate a value with `openssl rand -hex 32`, then open `psql` inside the container (local connections there do not need the old password):

   ```sh
   docker compose exec postgres psql -U flare -d flare
   ```

   At the `flare=#` prompt, run `\password flare`, enter the new value twice, then `\q`. Put the same value in `POSTGRES_PASSWORD` in `.env` and apply it:

   ```sh
   docker compose up -d
   docker compose logs --tail=50 app
   ```

   Compose recreates both containers with the new value. The database volume and its data are unchanged.

PostgreSQL is no longer reachable from the host. Use `docker compose exec postgres psql -U flare -d flare` or `docker compose exec -T postgres pg_dump ...` for maintenance. If a tool on the host must connect, publish it on loopback only, in a `docker-compose.override.yml` next to the main file:

```yaml
services:
  postgres:
    ports:
      - '127.0.0.1:5432:5432'
```

The app is now published on loopback only, so other machines can no longer open `http://your-server:3000`. Put a reverse proxy in front, as described in the previous section. If you must publish port 3000 on every interface anyway, replace the mapping in a `docker-compose.override.yml` (the `!override` tag needs Docker Compose 2.24.4 or later), and firewall the port so only your proxy or trusted clients reach it:

```yaml
services:
  app:
    ports: !override
      - '3000:3000'
```

Without `!override`, Compose adds the mapping to the existing loopback one instead of replacing it.

Flare logs a startup warning while `NEXTAUTH_SECRET` is still `your-secret-key-here` or shorter than 32 characters. The warning does not stop the instance.

Next: [verify persistence and create a backup](/hosting/maintenance).
