---
description: A complete operator configuration reference with environment variables, defaults, email overrides, and persisted settings.
---

# Configuration reference

Flare separates server connection details from instance preferences. Configure PostgreSQL and authentication in the environment. Configure storage, registration, OIDC, appearance, and most product behavior in **Settings**. Those settings are stored in PostgreSQL, so they survive container recreation when the database persists.

## How changes take effect

| Configuration source        | Used for                                                          | How to apply                                                                 |
| --------------------------- | ----------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Deployment environment      | Database, public origin, secrets, logging, webhook network policy | Recreate/redeploy the app process                                            |
| Settings in PostgreSQL      | Instance behavior, storage credentials, access, design, email     | Save in the appropriate Settings section                                     |
| Profile in PostgreSQL       | Personal appearance, upload defaults, recipes, tokens, webhooks   | Save in Profile                                                              |
| Email environment overrides | Any operator-facing email setting                                 | Recreate/redeploy; overridden controls are marked **Managed by environment** |

For email, precedence is **environment or secret file → saved value → default**. Removing an override reveals the saved fallback; the override is not copied into the database. Other settings do not have an equivalent generic environment mapping.

Saved settings apply from the next request without a restart. Each request checks the saved configuration's revision in PostgreSQL and reuses the settings it already read only while that revision is unchanged and Flare's own code hasn't been reloaded, as happens in development. A change saved through another replica, written by a maintenance script, or edited directly in the database is therefore seen on the next request too. That includes storage: each process keeps one storage connection and replaces it at its first file operation after the storage settings change. Earlier versions kept it until that same process saved a storage change, so other replicas needed a restart.

Each save checks the whole settings document, the saved values merged with the change. A submitted value the check refuses answers `400` with **Could not update settings. Check the values and try again.** and saves nothing. If the saved document itself no longer passes the check, for example after an edit made directly in the database, the save answers `500` and the server logs which value failed; restore or correct that value. Earlier versions answered both cases the same way: `400` from Settings and `500` from the older whole-settings form, without a log line. Reading such a document fails too: until the value is corrected, pages show **Something went wrong** and API requests that read the settings answer `500`, where earlier versions silently used the default settings. [Troubleshooting](./troubleshooting#pages-show-something-went-wrong) covers this and an unreachable database.

## Core environment variables

| Variable                              | Default                                                      | Purpose                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ------------------------------------- | ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`                        | Required                                                     | PostgreSQL connection string, for example `postgresql://flare:password@db:5432/flare?schema=public`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `NEXTAUTH_URL`                        | Set explicitly                                               | Canonical public origin, including `https://`; used for authentication, generated links, origin checks, passkey origin/RP hostname, email's default public URL, and the [MCP server](#mcp-server) address agents connect to and sign in at                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `NEXTAUTH_SECRET`                     | Set explicitly                                               | Stable random session secret and authenticator encryption key; also the fallback key for stored SMTP/outbox secrets, webhook secrets, and invite links, and the source of the key that signs an [agent's sign-in request](#mcp-server)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `LOG_LEVEL`                           | `info` in production; `debug` in development                 | `fatal`, `error`, `warn`, `info`, `debug`, or `trace`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `FLARE_WEBHOOK_ALLOW_PRIVATE_NETWORK` | Disabled                                                     | Only the exact value `true` permits HTTP webhook URLs and private/reserved destination addresses                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `FLARE_EMAIL_ENCRYPTION_KEY`          | `NEXTAUTH_SECRET`                                            | Optional dedicated key for encrypted SMTP credentials, mail payloads, webhook signing secrets, and invite links; at least 32 characters                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `FLARE_EMAIL_ENCRYPTION_KEY_FILE`     | Unset                                                        | Read the dedicated encryption key from a file; mutually exclusive with the direct variable                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `FLARE_RELEASE_CHANNEL`               | `stable`                                                     | `rolling` selects prerelease update checks, display, and rolling documentation links; other values resolve to stable                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `FLARE_COMMIT_SHA`                    | Unset                                                        | Build identity shown for rolling releases; use the actual source commit                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `FLARE_CLIENT_IP_HEADER`              | Unset                                                        | One header your edge overwrites with the client address, such as `CF-Connecting-IP`; when set, `X-Real-IP` and `X-Forwarded-For` are ignored                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `FLARE_AUDIT_RETENTION_DAYS`          | Unset (keep every audit event)                               | Whole number of days, 1 to 36,500, after which audit events are deleted; `0` or unset keeps them all. Read at startup                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `FLARE_FFMPEG_PATH`                   | `ffmpeg` on the `PATH`                                       | The ffmpeg program Flare runs to take [video thumbnails](/api/files#thumbnails) and link-preview frames. The official image includes ffmpeg; set this when a source install keeps it elsewhere                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `FLARE_VISUAL_SEARCH_MODEL_DIR`       | `uploads/.models/clip-vit-b32-int8` in the working directory | A directory that already holds the [visual search](/admin/#visual-search) model's four files, for servers that can't reach Hugging Face. Flare uses it as it is and never downloads into it. Copy `vision_model_quantized.onnx`, `text_model_quantized.onnx`, `tokenizer.json` and `tokenizer_config.json` from a Flare that downloaded them, or from [the pinned revision](https://huggingface.co/Xenova/clip-vit-base-patch32/tree/6b7c523703ae26e39be4b03774966f8571c7f523) (the `.onnx` files are in its `onnx` folder)                                                                                                                                                                                                                               |
| `FLARE_OCR_MODEL_DIR`                 | `uploads/.models/pp-ocrv6-small` in the working directory    | A directory that already holds the [OCR](/admin/#background-image-ocr) model's three files, for servers that can't reach Hugging Face. Flare uses it as it is and never downloads into it. Copy `detection.onnx`, `recognition.onnx` and `recognition.yml` from a Flare that downloaded them, or download them from the pinned revisions and rename them: [`inference.onnx` of the detector](https://huggingface.co/PaddlePaddle/PP-OCRv6_small_det_onnx/tree/28fe5895c24fd108c19eb3e8479f4ab385fbfc62) becomes `detection.onnx`, and [`inference.onnx` and `inference.yml` of the recognizer](https://huggingface.co/PaddlePaddle/PP-OCRv6_small_rec_onnx/tree/b8f84f0b80c529de40b4fbb3544b84fa7233a513) become `recognition.onnx` and `recognition.yml` |
| `FLARE_CORS_ORIGINS`                  | Unset (no cross-origin browser access)                       | Origins whose web apps may call the named-token API, read file content, and use the [MCP server](#mcp-server) from a browser, separated by commas or spaces, or `*` for any site; see [cross-origin browser access](#cross-origin-browser-access)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `FLARE_CONFIG_FILE`                   | Unset                                                        | Path to a JSON [config file](#config-file) of instance settings that Flare applies at startup and keeps from being changed in Settings                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |

Flare reads `NEXTAUTH_URL` as an `http` or `https` URL without a username or password. [Browser origin checks](/hosting/reverse-proxy#browser-origin-checks) explain which requests it lets through and what Flare does with any other value.

`DATABASE_URL` and `NEXTAUTH_SECRET` do not have Flare-provided `_FILE` variants. If your host supplies these through secret files, use its supported environment injection mechanism. Never assume every environment variable in this table supports a `_FILE` suffix.

Each Flare process keeps one PostgreSQL connection pool, shared by its pages, API requests, and background workers. By default the pool's size is twice the machine's physical CPU count plus one: 9 connections on a machine with four physical CPUs. To change that, add `connection_limit` to `DATABASE_URL`, for example `postgresql://flare:password@db:5432/flare?schema=public&connection_limit=5`. Every running Flare process, replicas included, needs room for its pool within PostgreSQL's `max_connections`. Earlier versions could open separate pools for background workers, API requests, and pages in the same process, so one process could use up to three times as many connections.

The **Documentation** link in Settings and **Setup guide** link during setup use the version in the build's `package.json` and `FLARE_RELEASE_CHANNEL`. Stable versions link to their matching documentation archive. **Setup guide** opens the dedicated setup page from version 2.1.0 onward; earlier versions open their archive homepage with the original setup guidance. Rolling builds link to the latest published rolling handbook, not an archive for the specific `FLARE_COMMIT_SHA`. Other prerelease or unknown versions link to the version selector. For a custom build, keep its package version and release channel accurate; if its source differs from a published release, the linked guide may not describe those changes. Changing Flare's saved configuration version does not change these links.

Use a stable, random `NEXTAUTH_SECRET` of at least 32 characters from the beginning, for example the output of `openssl rand -hex 32`. Flare logs a startup warning, and still starts, when the value is `your-secret-key-here` (the example shipped in earlier repository files) or shorter than 32 characters. Creating webhooks, creating invite links, and enrolling an authenticator need encryption even when account email is disabled. Invite links are looked up by a digest, so an encryption key change only stops creators from copying existing links again; the links keep working. Authenticator secrets use a separate, domain-derived key from `NEXTAUTH_SECRET`; `FLARE_EMAIL_ENCRYPTION_KEY` does not replace that key. Changing the active encryption key without migrating encrypted values prevents existing secrets from being decrypted; [plan key rotation](/hosting/maintenance#secrets-and-key-rotation).

### Two-factor authentication and passkey configuration

No additional environment variable or instance switch enables these account features. Users opt in from [Sign-in security](/guide/security). Local authenticator setup requires an existing local password. Passkeys derive their allowed origin and relying-party hostname from `NEXTAUTH_URL`; set it to the canonical public HTTPS origin. HTTP localhost is available for local development. Do not change the hostname as a way to test production passkeys: credentials belong to the hostname where they were registered.

**Require passkey to sign in** is a separate account choice, off by default for new and existing accounts. It is not enabled by registering a passkey or setting an environment variable. Activation requires a registered passkey, a passkey confirmation within five minutes, and an account email address. It blocks password and OIDC sign-in for that account and issues a separate set of ten emergency passkey recovery codes. Password/email resets and the email-policy override do not turn it off. [Plan recovery and hostname changes](./maintenance#required-passkey-migration) before users rely on it.

All replicas must use the same stable `NEXTAUTH_SECRET`, including for decrypting authenticator secrets. A separate email encryption key does not make changing `NEXTAUTH_SECRET` safe for authenticators. Preserve the secret with your database backups and follow the [migration and key guidance](./maintenance#two-factor-authentication-and-passkey-migration).

### Sessions and audit configuration

[Active sessions and login history](/guide/account#login-history-and-active-sessions) are stored in PostgreSQL and available without an opt-in switch. Browser sessions expire after 30 days; activity updates are throttled to one minute. Personal login history covers 90 days, with bounded worker cleanup; session rows are eligible for cleanup 90 days after expiry. [Instance audit logging](/admin/audit) likewise starts automatically after the migration, and the viewer requires `audit.read`. Audit logging has no on/off switch. Events are kept until you set `FLARE_AUDIT_RETENTION_DAYS`; each process then deletes older events about a minute after it starts and hourly afterwards, one process at a time, and records an `audit.retention.applied` event for each run that deletes anything. [Audit retention](/admin/audit#retention-and-operational-limits) explains the behavior and why it is not an in-app setting. `LOG_LEVEL` controls application diagnostics, not the audit viewer's event filters. Plan for [database growth, migration, and restore behavior](./maintenance#sessions-and-audit-log-migration).

### Archive limits

[Archive browsing, extraction, and creation](/guide/archives) use fixed limits rather than environment variables or instance switches. Browsing has no archive-size limit and lists up to 100,000 entries, reading at most a 64 MiB ZIP central directory and spending at most 2 minutes listing a TAR, TAR.GZ, or GZIP, or 64 GiB of uncompressed data for a TAR.GZ or GZIP. Each process reads two listings at once with 32 waiting, caps each listing at about 64 MiB of memory, caches about 128 MiB of finished listings, and streams up to 64 entry responses, 8 per account or IP address. Extraction and creation keep 256 MiB per input/output archive or member, 512 MiB expanded/selected total, 1,000 entries, 100 selected files, 20 path levels, 1,024 path characters, a 120-second deadline, and two concurrent operations per process with one per account. Shared requests first complete a separately limited body read (16 KiB, five seconds, 32 pending reads per process), schema validation, and file authorization before any archive data is read. Share pages allow 120 listing and 600 entry requests per IP per minute per process. Busy/rate-limited requests return `429`; expired deadlines return `408`. Upload-size and account-quota settings still apply when publishing new outputs and can impose lower limits. Protected-share previews sign their unlock cookie with a key derived from `NEXTAUTH_SECRET`. Review [archive resource requirements](./storage#archive-processing).

Creation and extraction default to private/no expiration, bypassing the account's default upload profile. Users can explicitly select an owned profile for its visibility, tags, expiration, naming, and share style; this may make outputs public. Existing upload permissions and profile revision checks apply. The destination folder is chosen separately.

### Config file

`FLARE_CONFIG_FILE` names a JSON file of instance settings, so they live in version control beside your Compose file instead of only in the database. Flare applies it when it starts, and the settings it sets can't be changed in Settings, through the API or by an agent until the file stops setting them. The format is the [settings file](/admin/#settings-file) that **Settings → General → Export** downloads, with a `revision` added:

```json
{
  "version": 1,
  "revision": 1,
  "settings": {
    "general": {
      "registrations": { "enabled": false },
      "features": { "shortLinks": false, "folderSharing": false },
      "frontDoor": "welcome",
      "storage": {
        "everyoneUploadSize": { "value": 100, "unit": "MB" },
        "uploadDefaults": { "visibility": "PRIVATE" }
      }
    }
  }
}
```

Start from an export and delete what you don't want the file to hold. Setting paths are the ones the export uses; the [settings file](/admin/#settings-file) section lists what it can hold. Text such as the Terms page goes in as one JSON string, with `\n\n` between paragraphs. Secrets, the storage provider, single sign-on, email and appearance can't go in it: email has its [own variables](#email-environment-variables), and the rest is set up in Settings.

**Revision.** A whole number from 1. Raise it every time you change the file. At startup Flare compares it with the revision it last applied:

| The file's revision               | What happens                                                                                                         |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Higher, or nothing applied yet    | The file is applied and its settings are held. The log says `Applied the config file`.                               |
| The same, with the same contents  | Nothing; it is already applied.                                                                                      |
| The same, with different contents | Flare stops: `revision 2 was already applied with different contents. Raise the revision whenever the file changes.` |
| Lower                             | Skipped with a warning, because a newer deployment already applied its own.                                          |

So two replicas running different deployments can't take turns applying their files, and an old replica that restarts doesn't undo a newer file. Contents means the settings and their values: the order the file writes them or their keys in, and its spacing, don't count.

**Held settings.** Each setting the file sets shows a lock and **Set by config file** in its Settings card, and its control is read only. Saving a change to it answers `409` with `code: "pinned"`, from Settings, `PATCH /api/settings`, a settings import or MCP. Saves that repeat its value, such as the legacy whole-settings form, still work. Settings the file leaves out stay editable. [Setup](/admin/setup) keeps what the file set.

<Screenshot src="/screenshots/preferences/settings-pinned.png" alt="The Features card with a lock and the line Short links and Folder sharing are set by config file; their switches are dimmed and off, while Pastes and Webhooks stay on and can be changed" caption="Settings a config file holds are read only." />

**Stop holding a setting.** Remove it from the file and raise the revision; it keeps the file's value and can be changed in Settings again. Unsetting `FLARE_CONFIG_FILE` releases every setting the same way when Flare next starts, and logs a warning that says so. If PostgreSQL isn't reachable then, Flare keeps trying in the background without holding up startup, and releases them once it answers.

**When Flare won't start.** A file that can't be read, isn't valid JSON, sets something a settings file can't hold (including a mistyped key inside a value, such as `units` in a size), has a value Settings would refuse, or repeats a revision with different contents stops Flare at startup with the reason in the log, starting with `FLARE_CONFIG_FILE:`. Fix the file and start again; nothing from it was saved. While PostgreSQL is still starting, Flare waits up to two minutes for it before giving up. Without `FLARE_CONFIG_FILE`, startup never waits for the file.

**Several replicas.** Mount the same file, with the same `FLARE_CONFIG_FILE`, on every replica. Before adding it, upgrade every replica to a version that understands it: older versions don't hold settings, so they would let people change them. A replica started without the variable releases every held setting.

### Cross-origin browser access

Browsers block a web app on another site from reading Flare's answers unless Flare allows it. `FLARE_CORS_ORIGINS` lists the sites that may, so a PWA or other web app someone builds can upload, list files and manage short links with a [named token](/api/authentication#call-flare-from-a-web-app). Scripts, servers, ShareX and other uploaders don't need it, and Flare's own pages never do.

```sh
# Specific apps, including a local dev server
FLARE_CORS_ORIGINS=https://app.example.com,http://localhost:5173
# Any site
FLARE_CORS_ORIGINS=*
```

- **Unset or empty** (the default) sends no CORS headers, as every earlier build did. Existing installations change nothing until you set it.
- **Origins** are a scheme, hostname and optional port, without a path, exactly as the browser sends them in `Origin`: `https://app.example.com`, not `app.example.com` or `https://app.example.com/pwa`. A default port such as `:443` is ignored. Flare echoes a listed origin back and adds `Vary: Origin`.
- **`*`** allows any site. Use it for an instance whose users bring their own apps, or when a CDN caches file content ([CORS and proxies](./reverse-proxy#cors-and-proxies)). It is safe in the sense that matters most: a site still needs a token to act for anyone, and it can't read answers a visitor's session cookie authorized.
- Only `http` and `https` origins can be listed. A page opened straight from a file sends `Origin: null`, which only `*` allows; serve it from a local web server instead to list it. Browser extensions with host permissions for your instance don't need the setting.

Either way, the setting covers only the methods named tokens can call and anonymous reads of file content. Flare never sends `Access-Control-Allow-Credentials`, so another site can't read an answer a visitor's session cookie authorized, and session-only routes stay closed. What an app can do is limited by the token it holds; the [authentication guide](/api/authentication#call-flare-from-a-web-app) lists the routes and explains token storage.

Flare reads the variable on each request, but a container only sees a changed value after a restart. Entries that aren't origins are ignored with a startup warning such as `FLARE_CORS_ORIGINS ignores "app.example.com"`. Don't add CORS headers at your reverse proxy as well; see [CORS and proxies](./reverse-proxy#cors-and-proxies).

The same list governs browser-based clients of the [MCP server](#mcp-server): a listed origin may send `POST /api/mcp` with a token or with the access token of a sign-in. The endpoints an agent signs in through answer every origin whatever this list holds, because they read no cookie; see [browser clients and CORS](/api/mcp#browser-clients-and-cors). The server's upload and download URLs stay closed to other sites under every setting.

### MCP server

The [MCP server](/admin/agents) that AI agents connect to has no environment variable. It is the saved setting `general.mcp.enabled`, off by default and after an upgrade, which someone with `settings.security` changes in **Settings → Access**. Beside it, `general.mcp.administration`, also off by default and changed only by an administrator, decides whether agents may hold the [administration scopes](/admin/agents#administration-through-mcp). Neither has an environment variable, and neither can be changed through MCP. It runs inside the Flare process at `/api/mcp`, with the endpoints agents sign in through at `/api/oauth/…` and two documents under `/.well-known/`: there is no extra port, process, or worker service, and it keeps no session, so requests can go to any replica. What an operator should know:

- **`NEXTAUTH_URL` must be the address clients use.** The **Server URL** shown in Flare, every link in a tool's answer, and the upload and download URLs agents receive are built from it. An agent on another machine cannot use a URL that points to `localhost` or to a name it cannot resolve. Without `NEXTAUTH_URL`, Flare builds these from the host of each request.
- **`NEXTAUTH_URL` is also where agents sign in.** It is the issuer Flare names in its sign-in metadata, every sign-in endpoint is built from it, and access is issued for `NEXTAUTH_URL` followed by `/api/mcp` and no other address. A client that connects through a second hostname, an IP address, or another port is told to sign in at `NEXTAUTH_URL` and does not get through. The hosted Claude and ChatGPT apps connect from their vendors' servers, so for them it must be a public HTTPS address.
- **The proxy must pass `/.well-known/` to Flare.** Clients find the sign-in at `/.well-known/oauth-protected-resource/api/mcp` and `/.well-known/oauth-authorization-server`. A proxy that answers `/.well-known/` itself, for certificate challenges for example, must still send these two to Flare. See [agent sign-in behind a proxy](./reverse-proxy#agent-sign-in).
- **Sign-in keeps its state in the database.** Registered clients, authorization codes, connections, and token digests are rows, and the registration limit is counted there too, so any replica can serve any step. The consent request a browser carries for up to 10 minutes is signed with a key derived from `NEXTAUTH_SECRET`: every replica needs the same secret, as sessions already do, and changing it only makes sign-ins in progress start again. Without `NEXTAUTH_SECRET`, agents cannot sign in.
- **Sign-in puts no credential in Flare's own addresses.** The code goes to the client's redirect address, and tokens travel in request and response bodies. Flare's access logs see client IDs, PKCE challenges, and the signed consent request, none of which grants access.
- **Forward `Authorization` and keep request paths intact**, as for the [REST API](/api/authentication#troubleshoot-a-401-or-403). Answers to `POST /api/mcp` are JSON or a short event stream sent with `X-Accel-Buffering: no`. The server announces nothing, so no client holds a connection open between calls. Most calls answer at once, but extracting or creating an archive can take up to two minutes, and nothing is sent until it is done: a proxy must wait that long for the answer. nginx's `proxy_read_timeout` defaults to 60 seconds, which is too short; the [example configuration](./reverse-proxy) sets 300.
- **Uploads from agents are single requests.** An agent uploads a file from disk with one multipart `POST` to `/api/mcp/transfer/…`, up to the instance's maximum upload size, so the proxy's body limit must allow it. [Align all upload limits](./reverse-proxy#align-all-upload-limits) applies unchanged.
- **An account export is one long download.** An agent's export is a single `GET` to `/api/mcp/transfer/…` that Flare builds while it sends, as large as everything the account stores. It cannot be resumed, so a proxy that cuts off long responses breaks it.
- **Transfer URLs are short-lived bearer links, and they appear in proxy logs.** The path `/api/mcp/transfer/` followed by 43 characters is a secret: whoever has it can download one file, or one file inside an archive, for 10 minutes, upload one file within 15 minutes, or, with an export URL, download every file of one account once if the download starts within 15 minutes, all without a token. Flare rechecks the token and the role behind it on every use, records only the route template in its own audit log, and sends `Cache-Control: no-store` and `Referrer-Policy: no-referrer`. Access logs that record request paths hold these secrets for that long; treat them as you treat logs containing [invite links](./maintenance#invite-links-migration), or leave the path out of logging. Do not let a CDN cache anything under `/api/mcp`.
- **Browser-based MCP clients need `FLARE_CORS_ORIGINS`.** A request to `/api/mcp` with an `Origin` header that is neither Flare's own nor listed answers `403`. Command-line and desktop clients send no `Origin` and need nothing, and neither do the hosted Claude and ChatGPT apps, which call from their servers.
- **Call limits are per process.** The 120 calls a minute and 30 uploads a minute that each token or signed-in agent may make, and the 30 administration changes (a change refused for missing access is given back) and 60 invite changes a minute that each account may make through MCP, are counted in memory, so they reset on restart and each replica counts by itself. The limit on client registrations, 10 an hour for each client address and redirect host, is counted in the database and uses the [client address your proxy forwards](./reverse-proxy#client-addresses-and-rate-limits).
- **The audit log grows with use.** Every tool call is an audit event, reads included, and so are client registrations, sign-in requests, and connections made and ended. Set [`FLARE_AUDIT_RETENTION_DAYS`](#sessions-and-audit-configuration) if agents are busy and you keep no retention limit.
- **Database.** Migration `20261121000000_agent_transfers` adds the `AgentTransfer` table, which holds a digest and an expiry for each outstanding transfer URL. Rows last minutes: each process deletes expired ones every 15 minutes, and deleting an account deletes its rows. Migration `20261122000000_agent_sign_in` adds `OAuthClient`, `OAuthCode`, `AgentConnection`, and `AgentToken` for sign-in; the same cleanup keeps them small. See the [upgrade note](./maintenance#mcp-server).

While the setting is off, `/api/mcp`, `/api/mcp/transfer/…`, the sign-in endpoints, and the two `/.well-known/` documents answer `404` to every method and record nothing. The [MCP server reference](/api/mcp) has the protocol, limits, and audit details.

### Webhook network access

The default webhook policy accepts public HTTPS destinations only. Flare resolves and validates the destination at delivery time. Setting `FLARE_WEBHOOK_ALLOW_PRIVATE_NETWORK=true` lets instance users configure receivers on networks reachable by the server, including HTTP services. Enable it only when that access matches your deployment's intended users and network boundaries. There is no environment-configured per-host allowlist in this release.

## Container and framework variables

These belong to the app runtime or build tooling, rather than saved instance configuration.

| Variable                  | Official image behavior                                                                                     |
| ------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `PORT`                    | `3000`; the bundled Docker health check also targets port 3000, so change that check if you change the port |
| `HOSTNAME`                | Set to `0.0.0.0` in the image                                                                               |
| `NODE_ENV`                | `production`; development uses `pnpm dev`                                                                   |
| `NEXT_TELEMETRY_DISABLED` | `1` in the image; controls Next.js telemetry                                                                |
| `NEXT_RUNTIME`            | Set by Next.js; Flare initializes background workers for the Node runtime                                   |
| `VERCEL_ENV`              | A platform marker; `preview` enables recording eligibility when a recording token is present                |

The Dockerfile also sets Corepack/pnpm installation variables (`COREPACK_ENABLE_DOWNLOAD_PROMPT`, `COREPACK_HOME`, `pnpm_config_verify_deps_before_run`, and `HUSKY`) to make its packaged runtime work: the startup script's pnpm commands use the pnpm release and dependencies built into the image and never start an install. They are not Flare feature controls. Earlier images set `npm_config_verify_deps_before_run`, which pnpm 11 ignores, so each of those commands first compared the installed dependencies with the lockfile and would have tried to install them had they differed. Build identity arguments `FLARE_RELEASE_CHANNEL` and `FLARE_COMMIT_SHA` are baked into the official image by release workflows.

`FLARE_SKIP_BUILD_TYPECHECK` is a build-time switch, not a runtime setting. With the exact value `1`, `pnpm build` skips its TypeScript check; the Dockerfile takes a build argument of the same name and passes it on. Flare's own CI sets it for builds whose types a separate job already checks. Leave it unset for your own builds, so a build still stops on a type error.

Browser and backend session recording are no longer bundled with Flare. Existing installations need no database migration for this removal. Remove obsolete recording environment variables and recording-related Docker build arguments from deployment configuration; they no longer enable recording or production browser source maps.

## Email environment variables

Every variable in the following tables also accepts a `_FILE` variant. For example, `FLARE_EMAIL_SMTP_PASSWORD_FILE=/run/secrets/smtp_password` reads that file's contents, trimming trailing whitespace. Set **one** of the direct variable or its `_FILE` variant. Booleans must be exactly `true` or `false`; numbers must be nonnegative integer strings and satisfy the listed range. An override that breaks these rules, or an email encryption key Flare can't use, isn't something the Email tab can fix: loading, saving and testing there answer **Could not update email settings**, and the server log names the variable. Earlier versions showed the variable's problem in Settings → Email instead.

### Connection and sending

| Variable                           | Default                | Accepted values / effect                                                                 |
| ---------------------------------- | ---------------------- | ---------------------------------------------------------------------------------------- |
| `FLARE_EMAIL_ENABLED`              | `false`                | Turns automatic email sending and local email policies on or off                         |
| `FLARE_EMAIL_SMTP_HOST`            | Empty                  | SMTP server hostname                                                                     |
| `FLARE_EMAIL_SMTP_PORT`            | `465`                  | `1`–`65535`                                                                              |
| `FLARE_EMAIL_SMTP_SECURITY`        | `tls`                  | `tls`, `starttls`, `none`                                                                |
| `FLARE_EMAIL_SMTP_AUTHENTICATION`  | `true`                 | Whether SMTP login is required                                                           |
| `FLARE_EMAIL_SMTP_USERNAME`        | Empty                  | SMTP username                                                                            |
| `FLARE_EMAIL_SMTP_PASSWORD`        | Empty                  | SMTP password; prefer its `_FILE` form for mounted secrets                               |
| `FLARE_EMAIL_SMTP_CA`              | Empty                  | PEM custom certificate authority content, not a filename; use `_FILE` to read a PEM file |
| `FLARE_EMAIL_SMTP_TIMEOUT_SECONDS` | `15`                   | `3`–`120` seconds                                                                        |
| `FLARE_EMAIL_FROM_NAME`            | `Flare`                | Sender display name                                                                      |
| `FLARE_EMAIL_FROM_ADDRESS`         | Empty                  | Provider-authorized sender email address                                                 |
| `FLARE_EMAIL_REPLY_TO`             | Empty                  | Optional reply-to email address                                                          |
| `FLARE_EMAIL_PUBLIC_URL`           | Empty → `NEXTAUTH_URL` | Public account-link base; HTTPS required except for loopback testing                     |

### Recovery, verification, and address changes

| Variable                                   | Default   | Accepted values / effect                                                       |
| ------------------------------------------ | --------- | ------------------------------------------------------------------------------ |
| `FLARE_EMAIL_RECOVERY_ENABLED`             | `false`   | Password recovery for verified local accounts                                  |
| `FLARE_EMAIL_RECOVERY_TOKEN_MINUTES`       | `30`      | `5`–`120` minutes                                                              |
| `FLARE_EMAIL_RECOVERY_ROTATE_UPLOAD_TOKEN` | `false`   | Rotate the legacy upload token after a successful password reset               |
| `FLARE_EMAIL_VERIFICATION_MODE`            | `off`     | `off`, `optional`, `new_users`, `all_users`                                    |
| `FLARE_EMAIL_VERIFICATION_GRACE_DAYS`      | `7`       | `0`–`90` days for existing users when all-user enforcement is activated        |
| `FLARE_EMAIL_VERIFICATION_ADMIN_CREATED`   | `inherit` | `inherit` or `exempt` for accounts created by administrators                   |
| `FLARE_EMAIL_VERIFICATION_TRUST_OIDC`      | `false`   | Accept trusted provider proof for matching email when `email_verified` is true |
| `FLARE_EMAIL_VERIFICATION_TOKEN_HOURS`     | `24`      | `1`–`168` hours                                                                |
| `FLARE_EMAIL_CHANGES_ENABLED`              | `true`    | Allow confirmed address changes when email is enabled                          |
| `FLARE_EMAIL_CHANGES_REQUIRE_OLD_EMAIL`    | `false`   | Require old-address approval as well as new-address confirmation               |

Policy activation timestamps and the internal applied-mode marker are server-owned; they cannot be overridden through environment variables. Entering `all_users` starts a fresh existing-user grace window. Environment policy changes have no dashboard confirmation step, so verify an administrator's recovery address or exemption before applying them.

### Limits and delivery

| Variable                              | Default | Allowed range                                       |
| ------------------------------------- | ------- | --------------------------------------------------- |
| `FLARE_EMAIL_LIMITS_RESEND_SECONDS`   | `60`    | `30`–`3600`                                         |
| `FLARE_EMAIL_LIMITS_ADDRESS_PER_HOUR` | `5`     | `1`–`100`                                           |
| `FLARE_EMAIL_LIMITS_IP_PER_HOUR`      | `20`    | `1`–`1000`                                          |
| `FLARE_EMAIL_LIMITS_DAILY_LIMIT`      | `500`   | `1`–`100000`                                        |
| `FLARE_EMAIL_DELIVERY_MAX_ATTEMPTS`   | `3`     | `1`–`10`                                            |
| `FLARE_EMAIL_DELIVERY_RETRY_SECONDS`  | `60`    | `10`–`3600`; starting delay for exponential backoff |
| `FLARE_EMAIL_DELIVERY_CONCURRENCY`    | `2`     | `1`–`10` across the instance                        |
| `FLARE_EMAIL_DELIVERY_RETENTION_DAYS` | `14`    | `1`–`90`                                            |

### Email branding

| Variable                                    | Default                          |
| ------------------------------------------- | -------------------------------- |
| `FLARE_EMAIL_BRANDING_INSTANCE_NAME`        | `Flare`                          |
| `FLARE_EMAIL_BRANDING_LOGO_URL`             | Empty                            |
| `FLARE_EMAIL_BRANDING_ACCENT_COLOR`         | `#6366f1`; six-digit hex color   |
| `FLARE_EMAIL_BRANDING_FOOTER`               | Empty                            |
| `FLARE_EMAIL_BRANDING_SUPPORT_ADDRESS`      | Empty                            |
| `FLARE_EMAIL_BRANDING_SUBJECT_PREFIX`       | Empty                            |
| `FLARE_EMAIL_BRANDING_VERIFICATION_SUBJECT` | `Verify your email address`      |
| `FLARE_EMAIL_BRANDING_RESET_SUBJECT`        | `Reset your password`            |
| `FLARE_EMAIL_BRANDING_CHANGE_SUBJECT`       | `Confirm your new email address` |
| `FLARE_EMAIL_BRANDING_INTRO_TEXT`           | Empty                            |

Text is escaped into Flare's HTML and plain-text messages. These settings are not arbitrary executable templates. See [the email guide](/admin/email) for a staged rollout and delivery diagnostics.

## Settings stored in the database

These defaults describe a new instance before your setup choices. Existing instances retain saved settings during upgrades. A complete untouched earlier default palette is recognized when configuration is read and resolves to the current dark defaults, including in the Settings controls. This applies to the classic palette and to the studio's `theme.dark` in the published, draft and previous appearance and in imported packs; a studio palette that matches an earlier default except for a focus ring set to the primary color (the **Midnight** preset) resolves to the current Midnight. Customized palettes keep their saved colors. No environment variable or database migration is needed; see [appearance administration](../admin/appearance) for reset and preset controls.

| Setting                         | Default                                                               | Guide                                                                 |
| ------------------------------- | --------------------------------------------------------------------- | --------------------------------------------------------------------- |
| Public registration             | Enabled; empty disabled message                                       | [Access and users](/admin/users)                                      |
| Invite member limits            | 5 active invites per person; 1 use per invite; 30-day longest expiry  | [Invite links](/admin/users#set-member-limits)                        |
| Let everyone create invites     | Off; stored as the Everyone role's `invites.create` grant             | [Invite links](/admin/users#choose-who-can-invite)                    |
| Background OCR                  | Enabled                                                               | [General settings](/admin/#general)                                   |
| Visual search                   | Off                                                                   | [Visual search](/admin/#visual-search)                                |
| MCP server for AI agents        | Off                                                                   | [Agent access](/admin/agents)                                         |
| Credits footer                  | Shown                                                                 | [Appearance](/admin/appearance)                                       |
| Storage provider                | Local                                                                 | [Storage](/hosting/storage)                                           |
| S3 credentials / endpoint       | Empty; force path style off                                           | [S3](/hosting/storage#s3-compatible-storage)                          |
| Maximum file size               | 100 MB                                                                | [Limits](/hosting/storage#maximum-upload-size)                        |
| Everyone's storage limit        | Disabled; 10 GB when enabled                                          | [Limits for everyone](/hosting/storage#limits-for-everyone)           |
| Everyone's file size limit      | Off: up to the maximum file size                                      | [Limits for everyone](/hosting/storage#limits-for-everyone)           |
| Defaults for new uploads        | Public, original names, never expire                                  | [Defaults for new uploads](/hosting/storage#defaults-for-new-uploads) |
| OIDC                            | Disabled                                                              | [SSO](/admin/sso)                                                     |
| OIDC auto-provision             | Enabled                                                               | [SSO](/admin/sso)                                                     |
| OIDC verified-email requirement | Enabled                                                               | [SSO](/admin/sso)                                                     |
| OIDC auto-login                 | Disabled                                                              | [SSO](/admin/sso)                                                     |
| OIDC button                     | `Sign in with SSO`                                                    | [SSO](/admin/sso)                                                     |
| Legacy appearance               | Dark, default Flare colors, no custom favicon                         | [Appearance](/admin/appearance)                                       |
| Studio theme                    | Disabled; dark default mode; glow background; Inter font; radius 0.75 | [Appearance](/admin/appearance)                                       |
| Default share style             | Framed; show uploader, filename, and size; contain images             | [Sharing design](/admin/appearance#sharing)                           |
| Custom CSS / head HTML          | Empty                                                                 | [Advanced appearance](/admin/appearance#custom-css-and-head-html)     |

There are no supported `FLARE_STORAGE_*`, `FLARE_OIDC_*`, `FLARE_REGISTRATION_*`, or quota environment variables in the current implementation. Edit those controls in Settings. The `FLARE_URL`, `FLARE_TOKEN`, and `FLARE_WEBHOOK_SECRET` names used by example client scripts configure those scripts, not the server.

### Saved general and access fields

The following paths are relative to `settings` in Flare's saved configuration. They help operators compare a backup or a configuration export with the interface; use Settings to change them so validation and related updates run. They are **not environment variable names**.

| Saved path                                         | Initial value      | Meaning                                                                                                                       |
| -------------------------------------------------- | ------------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| `general.registrations.enabled`                    | `true`             | Allow local account registration                                                                                              |
| `general.registrations.disabledMessage`            | Empty string       | Message shown when registration is closed                                                                                     |
| `general.registrations.inviteLimits.activeInvites` | `5`                | Active invites a person without `users.create` can have, 1–100                                                                |
| `general.registrations.inviteLimits.usesPerInvite` | `1`                | Most accounts one invite from a person without `users.create` can create, 1–100                                               |
| `general.registrations.inviteLimits.lifetimeDays`  | `30`               | Longest expiry, in days, a person without `users.create` can choose, 1–365                                                    |
| `general.storage.provider`                         | `local`            | `local` or `s3`; one active provider for the instance                                                                         |
| `general.storage.s3.bucket`                        | Empty string       | Existing bucket name                                                                                                          |
| `general.storage.s3.region`                        | Empty string       | Provider region                                                                                                               |
| `general.storage.s3.accessKeyId`                   | Empty string       | Configured S3 credential identifier                                                                                           |
| `general.storage.s3.secretAccessKey`               | Empty string       | Configured S3 credential secret; protect database backups                                                                     |
| `general.storage.s3.endpoint`                      | Empty string       | Optional custom S3 API endpoint; saved settings normalize a missing scheme to HTTPS and remove trailing slashes               |
| `general.storage.s3.forcePathStyle`                | `false`            | Use path-style addressing with a custom endpoint                                                                              |
| `general.storage.quotas.enabled`                   | `false`            | Everyone's **Limit storage**: apply the allowance below unless another role or `quotas.bypass` lifts it                       |
| `general.storage.quotas.default.value`             | `10`               | Everyone's **Storage per account**; a role can set its own                                                                    |
| `general.storage.quotas.default.unit`              | `GB`               | Dashboard choices are MB or GB, using binary units; any unit other than `GB` is read as MB                                    |
| `general.storage.maxUploadSize.value`              | `100`              | Maximum size of one file an upload or archive creates; no role can allow more                                                 |
| `general.storage.maxUploadSize.unit`               | `MB`               | Dashboard choices are MB or GB, using binary units; any unit other than `GB` is read as MB                                    |
| `general.storage.everyoneUploadSize`               | `null`             | Everyone's **Largest file** as `{ value, unit }`; `null` allows up to the maximum upload size                                 |
| `general.storage.uploadDefaults.visibility`        | `PUBLIC`           | What uploads start as when the account, its profile and the upload choose nothing: `PUBLIC` or `PRIVATE`                      |
| `general.storage.uploadDefaults.expiration`        | `DISABLED`         | Default expiry: `DISABLED`, `HOUR`, `DAY`, `WEEK`, or `MONTH`                                                                 |
| `general.storage.uploadDefaults.expiryAction`      | `DELETE`           | What the default expiry does: `DELETE` or `SET_PRIVATE`                                                                       |
| `general.storage.uploadDefaults.randomizeFileUrls` | `false`            | Random names in links by default                                                                                              |
| `general.credits.showFooter`                       | `true`             | Show the instance's Flare credit footer                                                                                       |
| `general.features.pastes`                          | `true`             | Pastes can be made; `false` refuses new ones, administrators included                                                         |
| `general.features.shortLinks`                      | `true`             | Short links can be made or pointed somewhere new                                                                              |
| `general.features.folderSharing`                   | `true`             | Folders can get a new public link                                                                                             |
| `general.features.webhooks`                        | `true`             | Webhooks can be added, turned on, tested and sent; `false` cancels every delivery not yet sent                                |
| `general.frontDoor`                                | `signIn`           | What signed-out visitors to `/` see: `signIn` or `welcome`                                                                    |
| `general.pages.terms`                              | `""`               | The Terms page at `/terms`, as plain text; empty means not served or linked                                                   |
| `general.pages.privacy`                            | `""`               | The Privacy page at `/privacy`                                                                                                |
| `general.pages.contact`                            | `""`               | The Contact page at `/contact`, which share pages link as **Report**                                                          |
| `general.ocr.enabled`                              | `true`             | Queue background image text extraction                                                                                        |
| `general.visualSearch.enabled`                     | `false`            | Download the [visual search](/admin/#visual-search) model, index new images and videos, and match searches by what files show |
| `general.mcp.enabled`                              | `false`            | Serve the [MCP server](#mcp-server) for AI agents at `/api/mcp`, and the endpoints they sign in through                       |
| `general.oidc.enabled`                             | `false`            | Enable the configured OIDC provider                                                                                           |
| `general.oidc.issuer`                              | Empty string       | Provider issuer; discovery path is appended by Flare                                                                          |
| `general.oidc.clientId`                            | Empty string       | OIDC application identifier                                                                                                   |
| `general.oidc.clientSecret`                        | Empty string       | OIDC application secret; protect database backups                                                                             |
| `general.oidc.buttonText`                          | `Sign in with SSO` | Sign-in button label                                                                                                          |
| `general.oidc.autoProvision`                       | `true`             | Create eligible OIDC accounts inheriting Everyone                                                                             |
| `general.oidc.requireEmailVerified`                | `true`             | Require provider verification for a new identity                                                                              |
| `general.oidc.enforceSso`                          | `false`            | OIDC auto-login and suppression of local email recovery; explicit local password login remains available                      |

Setup also maintains `general.setup.completed` (initially `false`) and `general.setup.completedAt` (initially `null`). These are lifecycle state, not controls for recreating the first administrator. The top-level `version` is internal configuration-migration metadata, not the installed Flare release number. Do not reset setup fields or change version markers as an upgrade procedure.

### Saved appearance fields

Legacy appearance remains in `settings.appearance`: `theme` defaults to `dark`; `favicon` is initially `null`; `customColors` is the original HSL palette. `settings.advanced.customCSS` and `settings.advanced.customHead` are empty strings initially. A save that changes `customCSS` stores it trimmed, with at most one blank line in a row, whether it comes from Settings or the older whole-settings form; earlier versions tidied it only from the older form. The favicon and custom styles are separate from studio packs.

`theme` must be `dark`, `light`, or `system`. Each `customColors` entry needs a name made of letters and digits that starts with a lowercase letter, and an HSL triplet such as `222.2 84% 4.9%` or a hex color, which is stored as HSL. Submitted colors are merged into the saved palette, which holds at most 64 colors, counting the ones already saved. Saving other values, or a change that would take the palette past 64 colors, returns `400` and saves nothing. Values written by earlier builds or edited directly in the database are read leniently: an invalid theme counts as `dark`, invalid colors are ignored, and both are removed the next time any settings are saved.

The studio's published document lives under `settings.customization.published`. The same shape is used for a saved `draft` and `previous` document. Paths in this table are relative to that appearance document.

| Appearance path               | Initial value                                            | Choices or limit                                                               |
| ----------------------------- | -------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `brand.name`                  | `Flare`                                                  | 1–60 characters                                                                |
| `brand.tagline`               | `A free, modern, open source file upload platform`       | Up to 180 characters                                                           |
| `brand.logoLight`             | Empty string                                             | Embedded PNG/JPEG/WebP data URL, up to 256 KB                                  |
| `brand.logoDark`              | Empty string                                             | Embedded PNG/JPEG/WebP data URL, up to 256 KB                                  |
| `brand.footerText`            | `Flare is a free, open source, self-hostable file host.` | Up to 200 characters                                                           |
| `theme.enabled`               | `false`                                                  | Apply studio palettes rather than the original theme behavior                  |
| `theme.defaultMode`           | `dark`                                                   | `system`, `light`, `dark`                                                      |
| `theme.light`                 | Light palette below                                      | Full palette with six-digit hex colors                                         |
| `theme.dark`                  | Dark palette below                                       | Full palette with six-digit hex colors                                         |
| `theme.radius`                | `0.75`                                                   | 0–1.5 rem                                                                      |
| `theme.background`            | `glow`                                                   | `glow`, `plain`, `grid`                                                        |
| `theme.font`                  | `inter`                                                  | `inter`, `system`, `mono`                                                      |
| `sharing.defaultStyle`        | `framed`                                                 | `minimal`, `framed`, `delivery`                                                |
| `sharing.showUploader`        | `true`                                                   | Show uploader attribution                                                      |
| `sharing.showFilename`        | `true`                                                   | Show filename                                                                  |
| `sharing.showSize`            | `true`                                                   | Show formatted file size                                                       |
| `sharing.showExpiry`          | `true`                                                   | Show **Expires in …** on a file with a scheduled expiration                    |
| `sharing.showFooter`          | `null`                                                   | `null` inherits `general.credits.showFooter`; `true`/`false` override          |
| `sharing.imageFit`            | `contain`                                                | `contain` shows the whole image; `cover` fills the frame                       |
| `sharing.embedMode`           | `direct`                                                 | `direct` shows media on its own where an app can; `rich` always shows the card |
| `sharing.personalEmbeds`      | `true`                                                   | Let accounts choose their own embed mode and card                              |
| `sharing.siteNameTemplate`    | `{{instanceName}}`                                       | Card site name; up to 100 characters; empty leaves it off                      |
| `sharing.authorTemplate`      | Empty string                                             | Card author line; up to 100 characters; empty leaves it off                    |
| `sharing.titleTemplate`       | `{{filename}} ({{size}})`                                | Card title; up to 500 characters; empty shows the file's name                  |
| `sharing.descriptionTemplate` | `Uploaded by {{uploader}}`                               | Card description; up to 500 characters; empty leaves it off                    |
| `sharing.embedColor`          | Empty string                                             | Card accent as a six-digit hex color, or empty for none                        |

The four card templates support `{{filename}}`, `{{size}}`, `{{type}}`, `{{uploader}}`, `{{date}}`, `{{views}}`, and `{{instanceName}}`. Hidden details are omitted. An appearance saved before `sharing.embedMode` existed stored empty title and description templates to mean automatic text; Flare reads those as the initial values above until any setting is next saved, which stores them. [Appearance](/admin/appearance#embeds) describes the embed controls and the publish and recovery workflows. An account's own embed is stored with its preferences, not here.

Preview addresses are built from `NEXTAUTH_URL` when a request names its host. A request for another host, such as a second domain pointed at the same instance, gets addresses on that host, with `https` in production.

The customization wrapper also contains `version` (currently `1`), `revision` (initially `0`), `draft` and `previous` (initially `null`), and `publishedAt` (initially `null`). Flare manages these fields during saves, publishing, imports, and restoration. Revision checks protect against concurrent editors; do not strip or manually increment them to force a stale save.

### Palette fields and defaults

The studio uses the same field names for `theme.light` and `theme.dark`. The legacy `appearance.customColors` map uses these names too, with HSL components rather than hex values. The full starting values are below. Two earlier sets of dark defaults, in both the classic and studio forms, are kept only to recognize untouched installations, which then resolve to the current values: the original (`#020817` for the page, cards and popovers, and `#1e293b` for secondary, accent and borders, `#94a3b8` secondary text) and a lighter set (`#0c1426` cards, `#162036` popovers, `#33445f` secondary and accent, `#26334d` muted, `#303f59` borders, `#3a4a63` inputs and `#a8b5c9` secondary text on the `#020817` page).

| Field                   | Studio light | Studio dark | Legacy HSL          |
| ----------------------- | ------------ | ----------- | ------------------- |
| `background`            | `#f8fafc`    | `#010610`   | `220 88.2% 3.3%`    |
| `foreground`            | `#0f172a`    | `#f8fafc`   | `210 40% 98%`       |
| `card`                  | `#ffffff`    | `#040c1b`   | `219.1 74.2% 6.1%`  |
| `cardForeground`        | `#0f172a`    | `#f8fafc`   | `210 40% 98%`       |
| `popover`               | `#ffffff`    | `#071022`   | `220 65.9% 8%`      |
| `popoverForeground`     | `#0f172a`    | `#f8fafc`   | `210 40% 98%`       |
| `primary`               | `#0f172a`    | `#f8fafc`   | `210 40% 98%`       |
| `primaryForeground`     | `#f8fafc`    | `#0f172a`   | `222.2 47.4% 11.2%` |
| `secondary`             | `#e2e8f0`    | `#2d3b55`   | `219 30.8% 25.5%`   |
| `secondaryForeground`   | `#0f172a`    | `#f8fafc`   | `210 40% 98%`       |
| `muted`                 | `#f1f5f9`    | `#1e293b`   | `217.2 32.6% 17.5%` |
| `mutedForeground`       | `#475569`    | `#9aa8bc`   | `215.3 20.2% 67.1%` |
| `accent`                | `#e2e8f0`    | `#26334b`   | `218.9 32.7% 22.2%` |
| `accentForeground`      | `#0f172a`    | `#f8fafc`   | `210 40% 98%`       |
| `destructive`           | `#dc2626`    | `#991b1b`   | `0 62.8% 30.6%`     |
| `destructiveForeground` | `#ffffff`    | `#f8fafc`   | `210 40% 98%`       |
| `border`                | `#cbd5e1`    | `#222d40`   | `218 30.6% 19.2%`   |
| `input`                 | `#cbd5e1`    | `#1e293b`   | `217.2 32.6% 17.5%` |
| `ring`                  | `#64748b`    | `#cbd5e1`   | `212.7 26.8% 83.9%` |

Account-specific settings are stored separately from the instance configuration: personal theme preference, upload defaults and profiles, tool options, scoped tokens, webhook destinations, authenticator enrollment, passkey public credentials, and the passkey requirement are managed in **Profile**. Both recovery-code sets are stored as account-bound hashes. Their values do not override operator limits or grant administrator permissions. See [the user handbook](/guide/) and [API authentication](/api/authentication).

## Test-only database variables

The repository's integration suites use explicit disposable databases: `FLARE_ROLES_DATABASE_URL`, `FLARE_AVATAR_DATABASE_URL`, `FLARE_AUDIT_DATABASE_URL`, `FLARE_SECURITY_DATABASE_URL`, `FLARE_SETUP_DATABASE_URL`, `FLARE_FOLDERS_DATABASE_URL`, `FLARE_TAGS_DATABASE_URL`, `FLARE_CUSTOMIZATION_DATABASE_URL`, `FLARE_EMAIL_AUTH_DATABASE_URL`, `FLARE_EMAIL_DELIVERY_DATABASE_URL`, `FLARE_EMAIL_CONFIG_DATABASE_URL`, `FLARE_INVITES_DATABASE_URL`, `FLARE_TIMELINE_DATABASE_URL`, `FLARE_ARCHIVE_DATABASE_URL`, `FLARE_EXPIRY_DATABASE_URL`, and `FLARE_MCP_DATABASE_URL`. They are not production connection settings. These tests delete fixtures; never point them at an application database. The [permission/avatar test recipe](/contributing#database-permission-and-avatar-regression-tests) explains the separate database-name requirements and how to avoid accidentally skipping either suite.

The real role browser/API checks use `FLARE_ROLES_TEST_ORIGIN` (default `http://127.0.0.1:3060`) and optionally `PW_CHROMIUM_EXECUTABLE_PATH`. These are local test-runner inputs, not server configuration. The runner accepts only loopback hosts and changes its disposable fixtures; follow the [role testing recipe](/admin/roles#reproduce-the-permission-checks-locally).

The authentication database suite accepts only `flare_security_test_local` or `flare_security_test_ci` on `localhost` or `127.0.0.1`. Its connection URL must omit `schema` or provide one `schema=public` parameter; suffix names, other schemas, duplicate schema parameters, and any other URL query parameters are rejected. Follow the [security test recipe](/contributing#security-browser-checks-and-demos).

The [security browser demo](/contributing#security-browser-checks-and-demos) uses `FLARE_SECURITY_TEST_ORIGIN` (default `http://localhost:3061`), `FLARE_SECURITY_SCREENSHOTS` (optional output directory), and `FLARE_SECURITY_VIDEOS` (optional recording directory). These are test-runner inputs, not server features. Its seed script only accepts a PostgreSQL database named exactly `flare_auth_demo` on `localhost` or `127.0.0.1`, with `schema` omitted or set once to `public`. Names with suffixes, other schemas, duplicate schema parameters, and all other URL query parameters are rejected. The script resets its public demonstration accounts and security rate counters.

The [sessions/audit browser demo](/contributing#sessions-and-audit-browser-checks-and-demos) uses `FLARE_AUDIT_TEST_ORIGIN` (default `http://localhost:3071`), `FLARE_AUDIT_SCREENSHOTS` (optional output directory), and `FLARE_AUDIT_VIDEOS` (optional recording directory). These are test-runner inputs. Its seed accepts only a local PostgreSQL database named exactly `flare_audit_demo`, with no query parameters except an optional single `schema=public`. It replaces public demonstration accounts, clears security rate counters, and disables automatic OCR/OIDC in that isolated fixture.

The [invite browser demo](/contributing#invite-browser-checks-and-demos) uses `FLARE_INVITES_TEST_ORIGIN` (default `http://localhost:3073`), `FLARE_INVITES_SCREENSHOTS` (optional output directory), and `FLARE_INVITES_VIDEOS` (optional recording directory). These are test-runner inputs. Its seed accepts only a local PostgreSQL database named exactly `flare_invites_demo`, with no query parameters except an optional single `schema=public`; it deletes every invite, replaces its demonstration accounts, and closes registration in that isolated fixture. The invite database suite requires `FLARE_INVITES_DATABASE_URL` for a local database whose name starts with `flare_invites_test_`.

The audit database suite requires `FLARE_AUDIT_DATABASE_URL` for exactly `flare_audit_test` on `localhost` or `127.0.0.1`; only `schema=public` and `connection_limit` URL options are accepted. Without it, database cases are skipped. [Run the isolated regression checks](/contributing#audit-database-regression-checks).

The MCP database suite requires `FLARE_MCP_DATABASE_URL` for a database named exactly `flare_mcp_test` on `localhost` or `127.0.0.1`, with the migrations applied. It deletes every account, role, saved setting, and event in that database before each case. Without the variable the suite is skipped; CI supplies it. It checks token authentication, the on/off switch, transfer URLs, file search, audit events, and agent sign-in (registration, consent, codes, refresh tokens, revocation, what ends an account's agents, and cleanup) against real PostgreSQL; the other suites in `__tests__/mcp` and those in `__tests__/oauth` need no database. Follow the [MCP test recipe](/contributing#mcp-checks-and-captures).
