<div align="center">
  <img src="./public/icon.svg" alt="" width="88" height="88" />
  <h1>Flare</h1>
  <p><strong>Your own file host for screenshots, files, pastes and short links.</strong></p>

[![Release](https://img.shields.io/github/v/release/FlintSH/Flare?style=flat-square&logo=github&label=release)](https://github.com/FlintSH/Flare/releases)
[![Docker pulls](https://img.shields.io/docker/pulls/flintsh/flare?style=flat-square&logo=docker&logoColor=white)](https://hub.docker.com/r/flintsh/flare)
[![Discord](https://img.shields.io/discord/1006668059936829511?style=flat-square&color=5865F2&logo=discord&logoColor=white)](https://discord.gg/mwVAjKwPus)
[![MIT license](https://img.shields.io/github/license/FlintSH/Flare?style=flat-square)](LICENSE)

[**Website**](https://flintsh.github.io/Flare/) · [Documentation](https://flintsh.github.io/Flare/guide/) · [Install](#quick-start) · [API](https://flintsh.github.io/Flare/api/)

</div>

Flare runs in Docker on your own server, under your own domain, and needs a PostgreSQL
database. You can upload from the browser or straight from ShareX, Flameshot, Spectacle,
iTake or a shell script, and you get a link to share.

<p align="center">
  <a href="https://flintsh.github.io/Flare/">
    <picture>
      <source media="(prefers-color-scheme: light)" srcset="./.github/assets/readme/demo-light.webp" />
      <img src="./.github/assets/readme/demo-dark.webp" width="100%" alt="Recording of Flare: a screenshot is dropped onto the file library and uploads, the new file is opened, and Copy link on its share page confirms the link was copied." />
    </picture>
  </a>
  <br />
  <sub>Drop a file, open it, copy the link.</sub>
</p>

## What you get

- Config files for ShareX and iTake, a capture script for Flameshot and Spectacle, and a
  Bash upload script. Your upload token is already in them.
- A page and a direct link for each file. The page shows images, video, audio, PDFs, CSV
  files and code.
- Links that show the image or video in Discord, Slack and other chat apps, or a card with
  your own text.
- Pastes with syntax highlighting, and short links on your domain with a click counter.
- Folders, tags and a search that also finds the text in your images (OCR).
- Public, private and password-protected files. Flare can delete one, or make it private,
  on a date you choose.
- Two-factor, passkeys and single sign-on (OIDC).
- Accounts for other people, with invite links, roles, storage quotas and an audit log.
- Your own name, logo and colors, on the share pages too.
- Files on your disk or in any S3-compatible bucket.
- API tokens with scopes, an OpenAPI file and signed webhooks.

The [feature list](https://flintsh.github.io/Flare/features.html) links to the docs for each.

## Quick start

**Railway**

[![Deploy on Railway](https://railway.com/button.svg)](https://railway.com/template/JVT41u?referralCode=R5s8WT)

Deploy the template, then open `/setup` right away and create your account. The address is
public, and whoever gets there first becomes the administrator. Before you upload anything,
check with the [Railway guide](https://flintsh.github.io/Flare/hosting/railway.html) that
Flare has a volume, or your files are gone after the next redeploy.

**Docker Compose**

You need OpenSSL and Docker with the Compose plugin. PostgreSQL is in the compose file.

1. In an empty directory, create a `.env` with two random secrets:

   ```sh
   umask 077
   printf 'POSTGRES_PASSWORD=%s\nNEXTAUTH_SECRET=%s\nNEXTAUTH_URL=http://localhost:3000\n' \
     "$(openssl rand -hex 32)" "$(openssl rand -hex 32)" > .env
   ```

2. Expand **compose.yaml** below and save it in the same directory.
3. Start Flare:

   ```sh
   docker compose up -d
   ```

4. If that was on a server, run `ssh -L 3000:127.0.0.1:3000 you@your-server` on your own
   computer and leave it open. Flare only listens on `127.0.0.1:3000` there.
5. Open `http://localhost:3000/setup` and create your account. The first one is the
   administrator.

<details>
<summary><b>compose.yaml</b></summary>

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

</details>

To reach Flare from anywhere else, put it behind [a reverse proxy with HTTPS](https://flintsh.github.io/Flare/hosting/reverse-proxy.html),
set `NEXTAUTH_URL` in `.env` to your public address and run `docker compose up -d` again.
The [Docker guide](https://flintsh.github.io/Flare/hosting/docker.html) also covers a
server at home without a domain, and using your own database. The images are
`flintsh/flare` and `ghcr.io/flintsh/flare`, for AMD64 and ARM64.

To update, [take a backup](https://flintsh.github.io/Flare/hosting/maintenance.html#upgrade-flare),
then run `docker compose pull flare && docker compose up -d flare`.

## Screenshots

<picture>
  <source media="(prefers-color-scheme: light)" srcset="./.github/assets/readme/library-light.webp" />
  <img src="./.github/assets/readme/library-dark.webp" alt="Flare's file library with folders, filters and a grid of screenshots and images" />
</picture>
<p align="center"><sub>The library, with folders, filters and search.</sub></p>

<picture>
  <source media="(prefers-color-scheme: light)" srcset="./.github/assets/readme/screenshot-tools-light.webp" />
  <img src="./.github/assets/readme/screenshot-tools-dark.webp" alt="The Screenshot tools and scripts card in Profile, with downloads for ShareX, iTake, Flameshot, Spectacle and a Bash uploader" />
</picture>
<p align="center"><sub>In your profile, pick your screenshot tool and download its config.</sub></p>

## Documentation

Everything else is in the [handbook](https://flintsh.github.io/Flare/guide/). There's one
for each release since 2.1.0.

| I want to…               | Start with                                                                                                                                       |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Run Flare                | [Docker](https://flintsh.github.io/Flare/hosting/docker.html) · [Backups and upgrades](https://flintsh.github.io/Flare/hosting/maintenance.html) |
| Set up my screenshot app | [Screenshot tools](https://flintsh.github.io/Flare/guide/screenshot-tools.html)                                                                  |
| Share and organize files | [Sharing and privacy](https://flintsh.github.io/Flare/guide/sharing.html) · [File library](https://flintsh.github.io/Flare/guide/library.html)   |
| Run it for a group       | [Administration](https://flintsh.github.io/Flare/admin/) · [Roles](https://flintsh.github.io/Flare/admin/roles.html)                             |
| Build an integration     | [API](https://flintsh.github.io/Flare/api/) · [Webhooks](https://flintsh.github.io/Flare/api/webhooks.html)                                      |
| Fix a problem            | [Troubleshooting](https://flintsh.github.io/Flare/hosting/troubleshooting.html)                                                                  |

## Community

- [Discord](https://discord.gg/mwVAjKwPus) for help and updates
- [Issues](https://github.com/FlintSH/Flare/issues) for bugs and ideas
- [CONTRIBUTING.md](CONTRIBUTING.md) for working on Flare, and the
  [docs contribution guide](docs/site/contributing.md) for the handbook
- [SECURITY.md](SECURITY.md) if you've found a security problem

## License

Flare is MIT licensed and made by [FlintSH](https://fl1nt.dev). Icon designed by
[xNefas](https://ko-fi.com/xnefas/).
