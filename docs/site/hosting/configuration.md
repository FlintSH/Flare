---
title: Environment variables
description: Every environment variable you can set for Flare, with its default and what it does.
---

# Environment variables

With Docker Compose, add a variable under `environment:` of the Flare service and run `docker compose up -d`. A line in `.env` alone does nothing, because it only fills in a `${NAME}` in the Compose file, and `docker compose restart` doesn't pick up a change.

```yaml
services:
  flare:
    environment:
      FLARE_AUDIT_RETENTION_DAYS: '365'
```

Storage, quotas, upload size, sign-up, single sign-on, appearance and the MCP server have no variable. They're in **Settings**.

## Required

| Variable          | Default | What it does                                                                                                                                                                                                                                                                                                                          |
| ----------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`    | none    | Your PostgreSQL, such as `postgresql://flare:PASSWORD@db:5432/flare?schema=public`. In the password, write `/`, `#`, `?` and `%` as `%2F`, `%23`, `%3F` and `%25`.                                                                                                                                                                    |
| `NEXTAUTH_URL`    | none    | The exact address people open, such as `https://files.example.com`. A new hostname ends all passkeys, so [prepare for it](./reverse-proxy#move-to-a-new-domain-or-hostname) first.                                                                                                                                                    |
| `NEXTAUTH_SECRET` | none    | At least 32 random characters, for example from `openssl rand -hex 32`. Back it up, because [changing it](./maintenance#encryption-keys) signs everyone out and breaks authenticator codes. Without `FLARE_EMAIL_ENCRYPTION_KEY` it also breaks webhook secrets and the SMTP password, and then nobody can sign in while email is on. |

With a wrong `NEXTAUTH_URL`, for example `http` instead of `https`, people can usually still sign in with a password, but saving and uploading fail with `Cross-origin requests are not allowed.` Single sign-on, passkeys, agents, screenshot tools and links in emails use the address too.

Adding `_FILE` for a Docker secret doesn't work with these three. `AUTH_SECRET` works in place of `NEXTAUTH_SECRET` if that isn't set.

## Optional

| Variable                              | Default                             | What it does                                                                                                                                                                                                                                                                              |
| ------------------------------------- | ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `LOG_LEVEL`                           | `info`                              | From least to most: `silent`, `fatal`, `error`, `warn`, `info`, `debug`, `trace`. Any other word stops Flare from starting (`default level:verbose must be included in custom levels`).                                                                                                   |
| `FLARE_CLIENT_IP_HEADER`              | `X-Real-IP`, then `X-Forwarded-For` | The header your CDN puts the visitor's address in, such as `CF-Connecting-IP`. It's only safe if nobody can [get around the CDN](./reverse-proxy#behind-cloudflare-or-another-cdn).                                                                                                       |
| `FLARE_CORS_ORIGINS`                  | none                                | Sites whose [web apps may call Flare](../api/#call-flare-from-a-web-app), such as `https://app.example.com`, separated by commas. `*` allows every site.                                                                                                                                  |
| `FLARE_UPLOAD_RATE_LIMIT`             | no limit                            | How many uploads one account may start per minute.                                                                                                                                                                                                                                        |
| `FLARE_AUDIT_RETENTION_DAYS`          | no limit                            | After how many days Flare deletes [audit events](../admin/audit#how-long-it-s-kept) for good, 1 to 36,500. `0` deletes nothing.                                                                                                                                                           |
| `FLARE_WEBHOOK_ALLOW_PRIVATE_NETWORK` | `false`                             | `true` allows webhooks to private addresses and over plain HTTP. Everyone who can add webhooks can then reach your internal network.                                                                                                                                                      |
| `FLARE_EMAIL_ENCRYPTION_KEY`          | `NEXTAUTH_SECRET`                   | A separate key of at least 32 characters for the SMTP password, queued mail, webhook secrets and invite links. Adding or changing it later makes the saved ones unreadable, except invite links, and nobody can sign in unless you [turn email off first](./maintenance#encryption-keys). |
| `FLARE_EMAIL_ENCRYPTION_KEY_FILE`     | none                                | A file with that key. Set only one of the two.                                                                                                                                                                                                                                            |
| `FLARE_PG_POOL_MAX`                   | `4`, or `connection_limit` if lower | How many [connections](#database-connections) Flare may use for opening files, lists and short links, 1 to 100.                                                                                                                                                                           |
| `PRISMA_SCHEMA_DISABLE_ADVISORY_LOCK` | off                                 | `1` turns off the lock that stops two containers from migrating at once. Only needed [behind a pooler](#database-connections).                                                                                                                                                            |
| `FLARE_OCR_MODEL_DIR`                 | `uploads/.models/pp-ocrv6-small`    | Another folder for the model that reads text in images. Flare then downloads nothing, so [put the files there](#models-without-internet-access) yourself.                                                                                                                                 |
| `FLARE_VISUAL_SEARCH_MODEL_DIR`       | `uploads/.models/clip-vit-b32-int8` | The same for visual search.                                                                                                                                                                                                                                                               |
| `FLARE_FFMPEG_PATH`                   | `ffmpeg` on the `PATH`              | The ffmpeg for video thumbnails. The image has one.                                                                                                                                                                                                                                       |
| `PORT`                                | `3000`                              | The port Flare listens on. With Compose, change the published port instead.                                                                                                                                                                                                               |
| `FLARE_LISTEN_HOST`                   | all addresses                       | The one address Flare listens on, such as `127.0.0.1` if it runs without Docker behind a local proxy.                                                                                                                                                                                     |

Leave `NODE_ENV`, `HOSTNAME`, `FLARE_RELEASE_CHANNEL` and `FLARE_COMMIT_SHA` as the image sets them.

## Email environment variables

A variable wins over **Settings → Email**, where its field then says **Managed by environment**. Each one also works with `_FILE` at the end, such as `FLARE_EMAIL_SMTP_PASSWORD_FILE=/run/secrets/smtp_password`. If the password is a variable, make host, port, security and username variables too, because Settings then refuses to change them.

::: warning One wrong value locks everyone out
Flare checks all of these, even while email is off. With one bad value nobody can sign in, every signed-in page shows **Couldn't load this page** and every token request gets a `500`, while the health check still says ok. An empty switch, number, choice, color or subject is bad too, and that's what a `${NAME}` missing from `.env` gives you. So is a `_FILE` that Flare can't read, or setting a variable both with and without `_FILE`. `FLARE_EMAIL_ENABLED=false` doesn't help, so [look for the reason in the server log](../admin/email#if-nobody-can-sign-in) and correct the value.
:::

| Variable                                    | Default                          | What it does                                                                                                                                                                                                            |
| ------------------------------------------- | -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `FLARE_EMAIL_ENABLED`                       | `false`                          | Sends account email. With `true`, a missing host, sender, HTTPS address or login locks everyone out too, but there [`false` gets you back in](../admin/email#if-nobody-can-sign-in).                                    |
| `FLARE_EMAIL_SMTP_HOST`                     | none                             | Your provider's mail server, such as `smtp.example.com`.                                                                                                                                                                |
| `FLARE_EMAIL_SMTP_PORT`                     | `465`                            | Usually `587` with `starttls`.                                                                                                                                                                                          |
| `FLARE_EMAIL_SMTP_SECURITY`                 | `tls`                            | `tls`, `starttls` or `none`.                                                                                                                                                                                            |
| `FLARE_EMAIL_SMTP_AUTHENTICATION`           | `true`                           | `false` for a relay that takes mail without a login.                                                                                                                                                                    |
| `FLARE_EMAIL_SMTP_USERNAME`                 | none                             | Your login at the provider.                                                                                                                                                                                             |
| `FLARE_EMAIL_SMTP_PASSWORD`                 | none                             | The password for it.                                                                                                                                                                                                    |
| `FLARE_EMAIL_SMTP_CA`                       | none                             | A private CA certificate as PEM text. For a file, use `FLARE_EMAIL_SMTP_CA_FILE`.                                                                                                                                       |
| `FLARE_EMAIL_FROM_NAME`                     | `Flare`                          | The sender's name.                                                                                                                                                                                                      |
| `FLARE_EMAIL_FROM_ADDRESS`                  | none                             | A sender address your provider lets you use, such as `flare@example.com`.                                                                                                                                               |
| `FLARE_EMAIL_REPLY_TO`                      | none                             | Where replies go, if not to the sender.                                                                                                                                                                                 |
| `FLARE_EMAIL_PUBLIC_URL`                    | `NEXTAUTH_URL`                   | The address in email links, HTTPS except on `localhost`.                                                                                                                                                                |
| `FLARE_EMAIL_RECOVERY_ENABLED`              | `false`                          | Lets people with a verified address [reset their password](../admin/email#password-recovery) by email.                                                                                                                  |
| `FLARE_EMAIL_RECOVERY_ROTATE_UPLOAD_TOKEN`  | `false`                          | With `true`, a password reset also replaces the account upload token that older tool setups use.                                                                                                                        |
| `FLARE_EMAIL_VERIFICATION_MODE`             | `off`                            | [Who must verify](../admin/email#who-must-verify): `off`, `optional`, `new_users` or `all_users`. As a variable, `all_users` skips the check that an administrator can still sign in, so verify your own address first. |
| `FLARE_EMAIL_VERIFICATION_GRACE_DAYS`       | `7` days                         | How long existing accounts have after the switch to `all_users`, 0 to 90.                                                                                                                                               |
| `FLARE_EMAIL_VERIFICATION_ADMIN_CREATED`    | `inherit`                        | With `exempt`, accounts an administrator creates don't have to verify.                                                                                                                                                  |
| `FLARE_EMAIL_VERIFICATION_TRUST_OIDC`       | `false`                          | With `true`, an address your single sign-on provider has verified counts as verified.                                                                                                                                   |
| `FLARE_EMAIL_CHANGES_ENABLED`               | `true`                           | With `false`, addresses can only be changed in **Users** while email is on.                                                                                                                                             |
| `FLARE_EMAIL_CHANGES_REQUIRE_OLD_EMAIL`     | `false`                          | With `true`, the old address has to approve a change too.                                                                                                                                                               |
| `FLARE_EMAIL_LIMITS_DAILY_LIMIT`            | `500` messages                   | How many [messages](../admin/email#limits) Flare may send per day, 1 to 100,000.                                                                                                                                        |
| `FLARE_EMAIL_BRANDING_INSTANCE_NAME`        | `Flare`                          | Name at the top of messages.                                                                                                                                                                                            |
| `FLARE_EMAIL_BRANDING_LOGO_URL`             | none                             | Web address of a logo at the top of messages, without `?` or `#` in it.                                                                                                                                                 |
| `FLARE_EMAIL_BRANDING_ACCENT_COLOR`         | `#6366f1`                        | Button color, `#` and six hex digits. In the Compose file it needs quotes.                                                                                                                                              |
| `FLARE_EMAIL_BRANDING_FOOTER`               | none                             | Text at the end, up to 2,000 characters.                                                                                                                                                                                |
| `FLARE_EMAIL_BRANDING_SUPPORT_ADDRESS`      | none                             | An address for help, shown in messages.                                                                                                                                                                                 |
| `FLARE_EMAIL_BRANDING_SUBJECT_PREFIX`       | none                             | Goes in front of every subject.                                                                                                                                                                                         |
| `FLARE_EMAIL_BRANDING_VERIFICATION_SUBJECT` | `Verify your email address`      | Subject of the verification message.                                                                                                                                                                                    |
| `FLARE_EMAIL_BRANDING_RESET_SUBJECT`        | `Reset your password`            | Subject of the password reset.                                                                                                                                                                                          |
| `FLARE_EMAIL_BRANDING_CHANGE_SUBJECT`       | `Confirm your new email address` | Subject of the address change.                                                                                                                                                                                          |
| `FLARE_EMAIL_BRANDING_INTRO_TEXT`           | none                             | Text at the start, up to 2,000 characters.                                                                                                                                                                              |

## Database connections

A Flare container opens up to 7 connections plus two per physical CPU core, so 15 on four cores. If PostgreSQL runs out of them (`sorry, too many clients already`), add `&connection_limit=5` to `DATABASE_URL`. That makes at most 11, the limit plus 6. With `FLARE_PG_POOL_MAX=1` on top, it's 7.

Flare uses TLS when PostgreSQL offers it, but doesn't check the certificate. `&sslmode=require&sslaccept=strict` insists on both, with `&sslcert=/absolute/path/ca.pem` for a private CA. `sslmode=verify-full` doesn't, because Flare treats it like the default.

Behind a pooler in transaction mode, such as PgBouncer, add `&pgbouncer=true`, set `PRISMA_SCHEMA_DISABLE_ADVISORY_LOCK=1` and start one container at a time, because two could then migrate at once.

## Models without internet access

Flare downloads the models for [reading text in images and visual search](../admin/#reading-text-in-images-and-visual-search) from Hugging Face. If your server can't reach it, get the folder `.models` (187 MB) out of a Flare that has them with the first command, and put it into yours with the second:

```sh
docker compose cp flare:/app/uploads/.models .
docker compose cp .models flare:/app/uploads/
```

Without another Flare, make the folder yourself. Download these exact versions and name the files as shown. The first two rows go into `.models/pp-ocrv6-small` (31 MB), the last one into `.models/clip-vit-b32-int8` (156 MB). Flare doesn't check them. Before the second command, run `chmod -R a+rX .models` so that Flare may read them.

| File                                                                                                  | Where to get it                                                                                                                                                                  |
| ----------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `detection.onnx`                                                                                      | `inference.onnx` from [PP-OCRv6_small_det_onnx](https://huggingface.co/PaddlePaddle/PP-OCRv6_small_det_onnx/tree/28fe5895c24fd108c19eb3e8479f4ab385fbfc62)                       |
| `recognition.onnx`, `recognition.yml`                                                                 | `inference.onnx` and `inference.yml` from [PP-OCRv6_small_rec_onnx](https://huggingface.co/PaddlePaddle/PP-OCRv6_small_rec_onnx/tree/b8f84f0b80c529de40b4fbb3544b84fa7233a513)   |
| `vision_model_quantized.onnx`, `text_model_quantized.onnx`, `tokenizer.json`, `tokenizer_config.json` | The same names in [clip-vit-base-patch32](https://huggingface.co/Xenova/clip-vit-base-patch32/tree/6b7c523703ae26e39be4b03774966f8571c7f523), the first two in its `onnx` folder |
