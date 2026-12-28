---
title: Deploy with Docker
description: Run Flare with Docker Compose, create your account and put it on your domain.
---

# Deploy with Docker

You need a server with [Docker](https://docs.docker.com/engine/install/), its Compose plugin and OpenSSL. Plan for 1 GB of memory, and for more if you turn on [visual search](../admin/#reading-text-in-images-and-visual-search). Without a server, [use Railway](./railway).

## 1. Start Flare

In an empty directory on the server, create `.env` with two fresh secrets:

```sh
umask 077
printf 'POSTGRES_PASSWORD=%s\nNEXTAUTH_SECRET=%s\nNEXTAUTH_URL=http://localhost:3000\n' \
  "$(openssl rand -hex 32)" "$(openssl rand -hex 32)" > .env
```

Run this only once, keep the file and never put it in a public repository. New secrets would lock Flare out of its database and [could lock you out of your account](./maintenance#encryption-keys). If you pick the database password yourself, use only letters and digits, because it goes into a URL.

Save this next to it as `compose.yaml`:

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

Flare only answers on the server itself. At home, you can [open it to your network](#at-home-without-a-domain). Otherwise, run this on your own computer, not on the server, and leave it running:

```sh
ssh -L 3000:127.0.0.1:3000 you@your-server
```

Now open `http://localhost:3000/setup`. If it doesn't load within a minute, run `docker compose logs flare` and [look up the message](./troubleshooting#flare-won-t-start).

## 2. Create your account {#create-your-account}

::: warning Whoever fills in `/setup` first becomes the administrator
Create your account before your domain points at Flare, or right away if it already does.
:::

Save the password you choose. Until [password recovery](../admin/email#password-recovery) is on and your address is verified, you can only reset it [in the database](../admin/roles#get-back-in-through-the-database). Keep **Local storage** unless your [S3 bucket](./storage#s3-r2-and-minio) is ready. Choose **Private instance** unless strangers may sign up, because **Open registration** is preselected.

Leave **Set up appearance and email now** off and set up email in **Settings** once your domain works. Otherwise links in emails would go on pointing at `http://localhost:3000`.

If you had accounts here before, don't fill anything in, because Flare is [using an empty database](./troubleshooting#files-or-accounts-are-missing).

## 3. Put it on your domain

Point a subdomain such as `files.example.com` at the server and open ports 80 and 443. [Caddy](https://caddyserver.com/docs/install), installed on the server itself and [not in a container](./reverse-proxy#caddy), gets a certificate by itself once you add this to `/etc/caddy/Caddyfile` and run `sudo systemctl reload caddy`:

```text
files.example.com {
    reverse_proxy 127.0.0.1:3000 {
        header_up X-Real-IP {remote_host}
    }
}
```

For another proxy or Cloudflare, see [HTTPS and reverse proxies](./reverse-proxy).

Then change the address in `.env` to exactly what your browser will show:

```dotenv
NEXTAUTH_URL=https://files.example.com
```

Run `docker compose up -d flare` afterwards, because `docker compose restart` doesn't read `.env` again. Then sign in on your domain and upload a file. If you get `Cross-origin requests are not allowed.`, [the address is wrong](./troubleshooting#cross-origin-requests-are-not-allowed).

Once that works, [make a backup](./maintenance#make-a-backup). Never run `docker compose down -v`, because it deletes the database and every upload.

Leave the port on `127.0.0.1`, because Docker opens `3000:3000` past ufw, and whoever skips the proxy can send a false IP address and get around limits on password attempts.

### At home without a domain

Write `'3000:3000'` instead of `'127.0.0.1:3000:3000'` in `compose.yaml`, and your server's address in `.env`, such as `NEXTAUTH_URL=http://192.168.1.10:3000`. Then run `docker compose up -d` and open that address. Copy buttons, passkeys and account email don't work without HTTPS.

## Pin a version

`docker compose pull` gets the newest release unless you name one in `.env`, without the `v` it has on GitHub:

```dotenv
FLARE_IMAGE=flintsh/flare:3.3.0
```

Change it when you [upgrade](./maintenance#upgrade-flare).

## Use your own database, folder or user

Change the database or the folder before the first start, because Flare doesn't move what's in the old one. On a public Flare, an empty database shows `/setup` to everybody.

Your own PostgreSQL has to be version 13 or later. Remove `db` and `depends_on`, and point [`DATABASE_URL`](./configuration#required) at an empty database, otherwise the first start fails with `P3005`.

For uploads in your own folder, write `./uploads:/app/uploads`. Flare gives it to user `1001`, and if a network share refuses that, set the owner on the share.

To start the container without root, add this to the `flare` service:

```yaml
user: '1001:1001'
read_only: true
cap_drop: [ALL]
security_opt: ['no-new-privileges:true']
tmpfs:
  - /tmp
  - /app/tmp:uid=1001,gid=1001
```

If you use your own folder, run `mkdir -p uploads && sudo chown -R 1001:1001 uploads` first. If memory is short, mount a volume at `/tmp` instead, because Flare unpacks archives there.

Run only one Flare container, even with S3, because a second one breaks large uploads.

## Build your own image or run from source

The image has no package manager. Copy Debian over it first, and `apt-get` works:

```dockerfile
FROM flintsh/flare:latest
COPY --from=debian:trixie-slim / /
RUN apt-get update && apt-get install -y jq
```

To build Flare itself, you need Docker 25 or later and about 4.5 GB of memory. With less memory, add `--build-arg FLARE_SKIP_BUILD_TYPECHECK=1`.

```sh
git clone https://github.com/FlintSH/Flare.git
cd Flare
docker build -t flare:local .
```

Then set `FLARE_IMAGE=flare:local` in the `.env` from step 1 and run `docker compose up -d flare` there. Don't run it in the checkout, because its own `docker-compose.yml` would start a second PostgreSQL on the same data.

Without Docker, you need [Bun](https://bun.sh/docs/installation) 1.5 or later and PostgreSQL. Put `DATABASE_URL`, `NEXTAUTH_URL`, `NEXTAUTH_SECRET` and `FLARE_LISTEN_HOST=127.0.0.1` into `.env`, and run this in the checkout, now and after every update:

```sh
bun install --frozen-lockfile
bun server/prepare.ts
bun run build
bun run start
```

If the build runs out of memory, use `FLARE_SKIP_BUILD_TYPECHECK=1 bun run build`.

Without `FLARE_LISTEN_HOST`, Flare answers on every address, and a stranger could fill in `/setup` before you. Leave it out only if your proxy is on another machine.
