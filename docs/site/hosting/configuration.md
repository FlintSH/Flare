---
title: Environment variables
description: Every environment variable for Flare, its default and what it does.
---

# Environment variables

With Docker Compose, variables go under `environment:` in the Flare service:

```yaml
services:
  flare:
    environment:
      FLARE_AUDIT_RETENTION_DAYS: '365'
```

Then run `docker compose up -d` (a plain `docker compose restart` won't pick up the change). A line in `.env` isn't enough: it only fills in a `${NAME}` in the Compose file.

Storage, quotas, upload size, sign-up, single sign-on, appearance and the MCP server have no variable. They're in **Settings**.

## Required

| Variable          | Default | What it does                                                                                                                                                                               |
| ----------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `DATABASE_URL`    | none    | Your PostgreSQL, such as `postgresql://flare:PASSWORD@db:5432/flare?schema=public`. In the password, write `/`, `#`, `?` and `%` as `%2F`, `%23`, `%3F` and `%25`.                         |
| `NEXTAUTH_URL`    | none    | The exact address people open, such as `https://files.example.com`. A new hostname breaks all passkeys, so [prepare for the move](./reverse-proxy#move-to-a-new-domain-or-hostname) first. |
| `NEXTAUTH_SECRET` | none    | At least 32 random characters, for example from `openssl rand -hex 32`. If it isn't set, Flare uses `AUTH_SECRET`.                                                                         |

Keep a copy of `NEXTAUTH_SECRET` somewhere safe, and [read this before you change it](./maintenance#encryption-keys). A new one signs everyone out, breaks authenticator codes and, with email on, can lock everyone out.

If `NEXTAUTH_URL` is wrong, for example `http` instead of `https`, you can usually still sign in with your password. You'll notice when you save or upload something and get `Cross-origin requests are not allowed.` Single sign-on, passkeys, agents, screenshot tools and links in emails also need the right address.

There's no `_FILE` version of these three for Docker secrets.

## Optional

You can leave most of these alone. Set `FLARE_CLIENT_IP_HEADER` if Flare is behind a CDN, and `FLARE_LISTEN_HOST` if it runs without Docker.

| Variable                              | Default                             | What it does                                                                                                                                                                                                                                                                                                                                    |
| ------------------------------------- | ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `LOG_LEVEL`                           | `info`                              | From least to most: `silent`, `fatal`, `error`, `warn`, `info`, `debug`, `trace`. With any other word, such as `verbose`, Flare won't start and logs `default level:verbose must be included in custom levels`.                                                                                                                                 |
| `FLARE_CLIENT_IP_HEADER`              | `X-Real-IP`, then `X-Forwarded-For` | The header your CDN puts the visitor's address in, such as `CF-Connecting-IP`. That's only safe if visitors can't [get around the CDN](./reverse-proxy#behind-cloudflare-or-another-cdn).                                                                                                                                                       |
| `FLARE_CORS_ORIGINS`                  | none                                | Sites whose [web apps may call Flare](../api/#call-flare-from-a-web-app), such as `https://app.example.com`, separated by commas. `*` allows every site.                                                                                                                                                                                        |
| `FLARE_UPLOAD_RATE_LIMIT`             | no limit                            | How many uploads one account may start per minute.                                                                                                                                                                                                                                                                                              |
| `FLARE_AUDIT_RETENTION_DAYS`          | no limit                            | Flare deletes [audit events](../admin/audit#how-long-it-s-kept) after this many days, 1 to 36,500. `0` keeps them all.                                                                                                                                                                                                                          |
| `FLARE_WEBHOOK_ALLOW_PRIVATE_NETWORK` | `false`                             | `true` allows webhooks to private addresses and over plain HTTP. Everyone who can add webhooks can then reach your internal network.                                                                                                                                                                                                            |
| `FLARE_EMAIL_ENCRYPTION_KEY`          | `NEXTAUTH_SECRET`                   | A separate key of at least 32 characters for the SMTP password, queued mail, webhook secrets and invite links, so a new `NEXTAUTH_SECRET` doesn't affect them. [Turn email off](./maintenance#encryption-keys) before you add or change it, or nobody can sign in. Webhooks need [a new secret](../api/webhooks#replace-the-secret) afterwards. |
| `FLARE_EMAIL_ENCRYPTION_KEY_FILE`     | none                                | A file with that key, instead of the variable above.                                                                                                                                                                                                                                                                                            |
| `FLARE_PG_POOL_MAX`                   | `4`, or `connection_limit` if lower | How many [connections](#database-connections) Flare may use for opening files, lists and short links, 1 to 100.                                                                                                                                                                                                                                 |
| `PRISMA_SCHEMA_DISABLE_ADVISORY_LOCK` | off                                 | `1` turns off the lock for database migrations. Only needed [behind a pooler](#database-connections).                                                                                                                                                                                                                                           |
| `FLARE_OCR_MODEL_DIR`                 | `uploads/.models/pp-ocrv6-small`    | Another folder for the model that reads text in images. Flare won't download it there, so [put the files in](#models-without-internet-access) yourself.                                                                                                                                                                                         |
| `FLARE_VISUAL_SEARCH_MODEL_DIR`       | `uploads/.models/clip-vit-b32-int8` | The same for visual search.                                                                                                                                                                                                                                                                                                                     |
| `FLARE_FFMPEG_PATH`                   | `ffmpeg` on the `PATH`              | The ffmpeg for video thumbnails. The image has one.                                                                                                                                                                                                                                                                                             |
| `PORT`                                | `3000`                              | The port Flare listens on. With Compose, change the published port instead.                                                                                                                                                                                                                                                                     |
| `FLARE_LISTEN_HOST`                   | all addresses                       | The one address Flare listens on, such as `127.0.0.1` if it runs without Docker behind a local proxy.                                                                                                                                                                                                                                           |

The image sets `NODE_ENV`, `HOSTNAME`, `FLARE_RELEASE_CHANNEL` and `FLARE_COMMIT_SHA` itself. Don't change those.

## Email environment variables

Everything here is also in **Settings → Email**, but a variable overrides the setting.

To read a value from a file, add `_FILE` to the name, for example `FLARE_EMAIL_SMTP_PASSWORD_FILE=/run/secrets/smtp_password`. Once the password is a variable, Settings won't let you change the host, port, security or username either.

::: warning One typo can lock everyone out
If Flare can't use one of these values, nobody can sign in, even with email off. The cause can be a typo (`yes` instead of `true`), a `${NAME}` that's missing from `.env`, a `_FILE` that Flare can't read, or a variable that's set both with and without `_FILE`. [The server log](../admin/email#if-nobody-can-sign-in) says which one it is.
:::

| Variable                                    | Default                          | What it does                                                                                                                                                                                                   |
| ------------------------------------------- | -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `FLARE_EMAIL_ENABLED`                       | `false`                          | `true` turns on account email. If the host, sender address or login is missing, or `FLARE_EMAIL_PUBLIC_URL` isn't HTTPS, nobody can sign in. [`false` gets you back in](../admin/email#if-nobody-can-sign-in). |
| `FLARE_EMAIL_SMTP_HOST`                     | none                             | Your provider's mail server, such as `smtp.example.com`.                                                                                                                                                       |
| `FLARE_EMAIL_SMTP_PORT`                     | `465`                            | Usually `587` with `starttls`.                                                                                                                                                                                 |
| `FLARE_EMAIL_SMTP_SECURITY`                 | `tls`                            | `tls`, `starttls` or `none`.                                                                                                                                                                                   |
| `FLARE_EMAIL_SMTP_AUTHENTICATION`           | `true`                           | `false` for a relay that takes mail without a login.                                                                                                                                                           |
| `FLARE_EMAIL_SMTP_USERNAME`                 | none                             | Your login at the provider.                                                                                                                                                                                    |
| `FLARE_EMAIL_SMTP_PASSWORD`                 | none                             | The password for it.                                                                                                                                                                                           |
| `FLARE_EMAIL_SMTP_CA`                       | none                             | The certificate of a private CA, as PEM text.                                                                                                                                                                  |
| `FLARE_EMAIL_FROM_NAME`                     | `Flare`                          | The sender's name.                                                                                                                                                                                             |
| `FLARE_EMAIL_FROM_ADDRESS`                  | none                             | A sender address your provider lets you use, such as `flare@example.com`.                                                                                                                                      |
| `FLARE_EMAIL_REPLY_TO`                      | none                             | Where replies go, if not to the sender.                                                                                                                                                                        |
| `FLARE_EMAIL_PUBLIC_URL`                    | `NEXTAUTH_URL`                   | The address in email links, HTTPS except on `localhost`.                                                                                                                                                       |
| `FLARE_EMAIL_RECOVERY_ENABLED`              | `false`                          | Lets people with a verified address [reset their password](../admin/email#password-recovery) by email.                                                                                                         |
| `FLARE_EMAIL_RECOVERY_ROTATE_UPLOAD_TOKEN`  | `false`                          | With `true`, a password reset also replaces the account upload token that older tool setups use.                                                                                                               |
| `FLARE_EMAIL_VERIFICATION_MODE`             | `off`                            | [Who must verify](../admin/email#who-must-verify): `off`, `optional`, `new_users` or `all_users`. Verify your own address before you set `all_users`, or you could lock yourself out.                          |
| `FLARE_EMAIL_VERIFICATION_GRACE_DAYS`       | `7` days                         | How long existing accounts have to verify after you switch to `all_users`, 0 to 90.                                                                                                                            |
| `FLARE_EMAIL_VERIFICATION_ADMIN_CREATED`    | `inherit`                        | With `exempt`, accounts an administrator creates don't have to verify.                                                                                                                                         |
| `FLARE_EMAIL_VERIFICATION_TRUST_OIDC`       | `false`                          | With `true`, an address your single sign-on provider has verified counts as verified.                                                                                                                          |
| `FLARE_EMAIL_CHANGES_ENABLED`               | `true`                           | With `false`, addresses can only be changed in **Users** while email is on.                                                                                                                                    |
| `FLARE_EMAIL_CHANGES_REQUIRE_OLD_EMAIL`     | `false`                          | With `true`, the old address also has to approve a change.                                                                                                                                                     |
| `FLARE_EMAIL_LIMITS_DAILY_LIMIT`            | `500` messages                   | How many [messages](../admin/email#limits) Flare may send per day, 1 to 100,000.                                                                                                                               |
| `FLARE_EMAIL_BRANDING_INSTANCE_NAME`        | `Flare`                          | Name at the top of messages.                                                                                                                                                                                   |
| `FLARE_EMAIL_BRANDING_LOGO_URL`             | none                             | Web address of a logo at the top of messages, without `?` or `#`.                                                                                                                                              |
| `FLARE_EMAIL_BRANDING_ACCENT_COLOR`         | `#6366f1`                        | Button color, `#` and six hex digits. In the Compose file it needs quotes.                                                                                                                                     |
| `FLARE_EMAIL_BRANDING_FOOTER`               | none                             | Text at the end, up to 2,000 characters.                                                                                                                                                                       |
| `FLARE_EMAIL_BRANDING_SUPPORT_ADDRESS`      | none                             | An address for help, shown in messages.                                                                                                                                                                        |
| `FLARE_EMAIL_BRANDING_SUBJECT_PREFIX`       | none                             | Goes in front of every subject.                                                                                                                                                                                |
| `FLARE_EMAIL_BRANDING_VERIFICATION_SUBJECT` | `Verify your email address`      | Subject of the verification message.                                                                                                                                                                           |
| `FLARE_EMAIL_BRANDING_RESET_SUBJECT`        | `Reset your password`            | Subject of the password reset.                                                                                                                                                                                 |
| `FLARE_EMAIL_BRANDING_CHANGE_SUBJECT`       | `Confirm your new email address` | Subject of the address change.                                                                                                                                                                                 |
| `FLARE_EMAIL_BRANDING_INTRO_TEXT`           | none                             | Text at the start, up to 2,000 characters.                                                                                                                                                                     |

## Database connections

What starts with `&` below goes at the end of `DATABASE_URL`. If yours has no `?` yet, write `?` instead of the first `&`. Otherwise it all becomes part of the database's name, and Flare starts with a new, empty database.

A Flare container opens up to 7 connections, plus two for every physical CPU core. That's 15 on a machine with four cores. If PostgreSQL runs out (`sorry, too many clients already`), add `&connection_limit=5` to `DATABASE_URL`. Flare then opens at most 11, your limit plus 6. To get down to 7, also set `FLARE_PG_POOL_MAX=1`.

Flare uses TLS if PostgreSQL offers it, but it doesn't check the certificate. To make it insist on both, add `&sslmode=require&sslaccept=strict` (and `&sslcert=/absolute/path/ca.pem` for a private CA). `sslmode=verify-full` looks like it should do that, but Flare treats it like the default.

For a pooler in transaction mode, PgBouncer for example, add `&pgbouncer=true` and set `PRISMA_SCHEMA_DISABLE_ADVISORY_LOCK=1`. After that, never start two containers at once, or both might migrate the database.

## Models without internet access

Flare downloads the models for [reading text in images and visual search](../admin/#reading-text-in-images-and-visual-search) from Hugging Face. If your server can't reach it, copy the folder `.models` (187 MB) out of a Flare that has them and into yours:

```sh
docker compose cp flare:/app/uploads/.models .
docker compose cp .models flare:/app/uploads/
```

If you don't have another Flare, download the files below. Take exactly these versions (Flare doesn't check them) and name them as shown. The first two rows go into `.models/pp-ocrv6-small` (31 MB), the last one into `.models/clip-vit-b32-int8` (156 MB). Then run `chmod -R a+rX .models` and the second command above.

| File                                                                                                  | Where to get it                                                                                                                                                                  |
| ----------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `detection.onnx`                                                                                      | `inference.onnx` from [PP-OCRv6_small_det_onnx](https://huggingface.co/PaddlePaddle/PP-OCRv6_small_det_onnx/tree/28fe5895c24fd108c19eb3e8479f4ab385fbfc62)                       |
| `recognition.onnx`, `recognition.yml`                                                                 | `inference.onnx` and `inference.yml` from [PP-OCRv6_small_rec_onnx](https://huggingface.co/PaddlePaddle/PP-OCRv6_small_rec_onnx/tree/b8f84f0b80c529de40b4fbb3544b84fa7233a513)   |
| `vision_model_quantized.onnx`, `text_model_quantized.onnx`, `tokenizer.json`, `tokenizer_config.json` | The same names in [clip-vit-base-patch32](https://huggingface.co/Xenova/clip-vit-base-patch32/tree/6b7c523703ae26e39be4b03774966f8571c7f523), the first two in its `onnx` folder |
