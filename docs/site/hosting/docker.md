---
title: Deploy with Docker
description: Run Flare with Docker Compose, create your account and put it on your domain.
---

# Deploy with Docker

You need a server with [Docker](https://docs.docker.com/engine/install/), its Compose plugin and OpenSSL, plus a domain if it isn't at home. Plan for 1 GB of memory (more with [visual search](../admin/#reading-text-in-images-and-visual-search)). If you don't have a server, [use Railway](./railway).

## 1. Start Flare

In an empty directory on the server, create a `.env` with two random secrets:

```sh
umask 077
printf 'POSTGRES_PASSWORD=%s\nNEXTAUTH_SECRET=%s\nNEXTAUTH_URL=http://localhost:3000\n' \
  "$(openssl rand -hex 32)" "$(openssl rand -hex 32)" > .env
```

Only run that once. With new secrets, Flare can't get into its database and [you might not get into your account](./maintenance#encryption-keys). Keep the file, and never put it in a public repository. If you pick the database password yourself, use only letters and digits.

Next to `.env`, save this as `compose.yaml`:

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
      - db

volumes:
  postgres_data:
  uploads:
```

Then start it:

```sh
docker compose up -d
```

For now, Flare only answers on the server itself. If the server is at home without a domain, [see below](#at-home-without-a-domain). Otherwise, run this on your own computer and leave it running:

```sh
ssh -L 3000:127.0.0.1:3000 you@your-server
```

Now open `http://localhost:3000/setup`. If it hasn't loaded after a minute, run `docker compose logs flare` on the server and [look up the message](./troubleshooting#flare-won-t-start).

## 2. Create your account {#create-your-account}

::: warning The first person to fill in `/setup` becomes the administrator
Do this right away, before your domain points at Flare.
:::

Put your password somewhere safe. Until [password recovery](../admin/email#password-recovery) is on and your address is verified, you can only reset it [in the database](../admin/roles#get-back-in-through-the-database).

If you don't have an [S3 bucket](./storage#s3-r2-and-minio), **Local storage** is fine, and you can [move your files](./storage#changing-backend-or-bucket) later. **Open registration** is preselected: anyone who finds your Flare [can sign up](../admin/roles#accounts-and-sign-up). If it's only for you or your friends, choose **Private instance**.

Leave **Set up appearance and email now** off, or the links in Flare's emails will still point at `http://localhost:3000` after step 3.

If this Flare already had accounts, don't fill in `/setup`: it's [looking at an empty database](./troubleshooting#files-or-accounts-are-missing).

## 3. Put it on your domain

Point a subdomain like `files.example.com` at the server and open ports 80 and 443. [Caddy](https://caddyserver.com/docs/install) gets the HTTPS certificate for you. Install it on the server ([not in a container](./reverse-proxy#caddy)), add this to `/etc/caddy/Caddyfile` and run `sudo systemctl reload caddy`:

```text
files.example.com {
    reverse_proxy 127.0.0.1:3000 {
        header_up X-Real-IP {remote_host}
    }
}
```

For another proxy or Cloudflare, see [HTTPS and reverse proxies](./reverse-proxy).

Then set `NEXTAUTH_URL` in `.env` to exactly what your browser will show:

```dotenv
NEXTAUTH_URL=https://files.example.com
```

Run `docker compose up -d flare` (a plain `docker compose restart` won't read the new `.env`). Then sign in on your domain and upload a file. If you get `Cross-origin requests are not allowed.`, [the address in `.env` is wrong](./troubleshooting#cross-origin-requests-are-not-allowed).

Once that works, [set up email](../admin/email#set-up-smtp) and [make a backup](./maintenance#make-a-backup). And never run `docker compose down -v`: the `-v` deletes the database and every upload.

Leave the `127.0.0.1` in `compose.yaml`. Without it, Docker opens port 3000 even if ufw blocks it, and anyone could skip your proxy and fake their IP address to get more password attempts.

### At home without a domain

Change `'127.0.0.1:3000:3000'` to `'3000:3000'` in `compose.yaml` and put your server's address into `.env`, for example `NEXTAUTH_URL=http://192.168.1.10:3000`. Then run `docker compose up -d` and open that address. Copy buttons, passkeys and email don't work without HTTPS.

## Pin a version

When you [upgrade](./maintenance#upgrade-flare), you get the newest release. To choose the version yourself, name it in `.env`, without the `v` it has on GitHub:

```dotenv
FLARE_IMAGE=flintsh/flare:3.3.0
```

## Use your own database or folder, or run without root {#use-your-own-database-folder-or-user}

Set up your own database or folder before the first start. Flare won't move anything over later, and an empty database brings back `/setup` for anyone to fill in.

With your own PostgreSQL (13 or later), take `db` and `depends_on` out of `compose.yaml` and point [`DATABASE_URL`](./configuration#required) at an empty database, or the first start fails with `P3005`.

For uploads in a folder of your own, change `uploads:/app/uploads` to `./uploads:/app/uploads`. The folder will belong to user `1001`.

To run without root, add this to the `flare` service:

```yaml
user: '1001:1001'
read_only: true
cap_drop: [ALL]
security_opt: ['no-new-privileges:true']
tmpfs:
  - /tmp
  - /app/tmp:uid=1001,gid=1001
```

If you use `./uploads`, run `mkdir -p uploads && sudo chown -R 1001:1001 uploads` first. With `tmpfs`, Flare unpacks archives in memory. If you don't have much, mount a volume at `/tmp` instead.

Run only one Flare container, even with S3, or large uploads will break.

## Build your own image or run from source

The image has no package manager until you copy Debian over it:

```dockerfile
FROM flintsh/flare:latest
COPY --from=debian:trixie-slim / /
RUN apt-get update && apt-get install -y jq
```

To build Flare itself, you need Docker 25 or later and about 4.5 GB of memory (less with `--build-arg FLARE_SKIP_BUILD_TYPECHECK=1`).

```sh
git clone https://github.com/FlintSH/Flare.git
cd Flare
docker build -t flare:local .
```

Then set `FLARE_IMAGE=flare:local` in the `.env` from step 1 and run `docker compose up -d flare` there. Don't use Compose in the checkout: its `docker-compose.yml` would start a second PostgreSQL on the same data.

Without Docker, you need [Bun](https://bun.sh/docs/installation) 1.5 or later and PostgreSQL. In the checkout, put `DATABASE_URL`, `NEXTAUTH_URL`, `NEXTAUTH_SECRET` and `FLARE_LISTEN_HOST=127.0.0.1` into `.env`. Without `FLARE_LISTEN_HOST`, Flare answers on every address and a stranger could fill in `/setup` before you.

Then run this, now and after every update:

```sh
bun install --frozen-lockfile
bun server/prepare.ts
bun run build
bun run start
```
