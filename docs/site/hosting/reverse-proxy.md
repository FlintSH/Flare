---
description: Put Flare behind HTTPS with Caddy or nginx, preserving client identity, large uploads, and authenticated file access.
---

# HTTPS and reverse proxies

Give Flare a dedicated hostname such as `files.example.com`. Set `NEXTAUTH_URL=https://files.example.com` and route the whole hostname to the application. Flare's routes and generated URLs assume it lives at the origin root; a `/flare` subdirectory deployment is not configured by this repository.

These examples assume the [Docker guide](/hosting/docker) with the application reachable from the host at `127.0.0.1:3000`. Point the hostname's DNS records to your server and allow inbound TCP ports 80 and 443.

## Caddy

For Caddy installed directly on the same server, add this to its Caddyfile:

```text
files.example.com {
    reverse_proxy 127.0.0.1:3000 {
        header_up X-Real-IP {remote_host}
    }
}
```

Validate and reload your configuration using your Caddy installation's service commands. Caddy's default reverse proxy preserves the request host and sets forwarding headers while ignoring untrusted incoming forwarding values. The explicit real-IP header also replaces a user-supplied value. If another CDN or load balancer sits before Caddy, configure trusted proxies for that actual upstream. [Caddy reverse-proxy documentation](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy).

When Caddy runs in Docker on the same Compose network, use `reverse_proxy flare:3000` and persist Caddy's certificate state. A container's loopback address does not reach the host or another container.

## nginx

This example assumes nginx runs on the host and TLS certificate files have already been provisioned at the shown paths. Replace the hostname and certificate paths with your own.

```nginx
server {
    listen 80;
    server_name files.example.com;
    return 308 https://$host$request_uri;
}

server {
    listen 443 ssl;
    server_name files.example.com;

    ssl_certificate /etc/letsencrypt/live/files.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/files.example.com/privkey.pem;

    # Example proxy ceiling: allow headroom for multipart request overhead.
    client_max_body_size 110m;
    client_body_timeout 300s;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_request_buffering off;
        proxy_buffering off;
        proxy_read_timeout 300s;
        proxy_send_timeout 300s;
    }
}
```

Check and reload:

```sh
sudo nginx -t
sudo systemctl reload nginx
```

The forwarding headers above assume nginx directly receives client requests. They intentionally replace incoming client-IP headers. If nginx is behind a trusted proxy, configure nginx's real-IP handling for that proxy before using `$remote_addr`. Request buffering and proxy timeout options are described in [nginx's proxy module documentation](https://nginx.org/en/docs/http/ngx_http_proxy_module.html).

## Align all upload limits

An upload crosses several independent limits: browser/tool behavior, CDN or tunnel, reverse proxy, Flare's maximum file size, the user's remaining quota, and available storage. Increasing the Flare setting does not change the others.

Flare defaults to a **100 MB** maximum file size, calculated in binary units, and supports limits in **TB** or **No limit** in **Settings → Storage**. The nginx example leaves extra room above that for a multipart request. If you increase the application limit, increase the proxy ceiling to fit the largest single request or chunk part you intend to accept. Flare's browser uploader adapts chunk part sizes automatically (from 5 MiB up to 1 GiB on local storage or direct-to-S3, and up to 64 MiB when proxying S3 parts through Flare) and automatically steps down part size or falls back to chunked transfers when a reverse proxy returns `413`. Direct single-request upload clients still send their whole file in one request. For S3 storage, enabling [bucket CORS](/hosting/storage#direct-browser-uploads-to-s3-cors) lets browser chunk parts bypass the reverse proxy altogether.

Builds before this fix cut every API request body off at 10 MB inside Flare itself, whatever the proxy allowed. Next.js copied a request's body when its proxy (formerly called middleware) ran for it and kept only the first 10 MB of the copy the route read. A direct upload larger than that failed with `500` and "Upload could not be completed." A chunk part between 10 MB and 64 MiB was stored short, so completing that upload failed with `400` and "Uploaded size does not match the declared file size." and Flare discarded it; no shortened file was published. Browser uploads were unaffected because the dashboard sends 5 MiB parts. Flare's server now hands each request body to its route as it arrives, without copying it, so bodies reach the routes whole, up to your configured limits. Retry uploads that failed this way after upgrading.

## Time limits

Flare doesn't limit how long it works on an answer: a slow one keeps its connection until it is ready, within Flare's own deadlines, such as 120 seconds for [archive work](/guide/archives), which then answers `408`. Your proxy's read timeout has to wait as long; the nginx example above sets 300 seconds.

The last request of an upload in parts is answered once the file is put together, and local storage copies all of it for that. Flare finishes the file even if your proxy stops waiting, and [the command an agent uploads with](/api/mcp#uploading) asks again.

Flare closes a connection when:

- its request headers haven't all arrived after about 10 seconds;
- its request body is still arriving after 5 minutes and then stops, or nearly stops, for 2 minutes. During the first 5 minutes a body can pause for any length of time;
- the client reads nothing of an answer for 2 minutes;
- it is kept alive and no new request comes for 2 minutes.

On Next.js, Flare refused a request whose body hadn't arrived after 5 minutes with `408`, waited 60 seconds for headers, and closed a kept-alive connection after 5 seconds. Rolling builds from 20 December 2026 until this fix closed any connection after 2 minutes without data, also while Flare was still working on the answer, which never arrived.

## Keep access decisions in Flare

Send file routes to the application. Do not publish the uploads directory as an unrestricted static directory; doing that would bypass the visibility and password checks on Flare's file routes. Similarly, do not add blanket shared caching for authenticated APIs, account pages, or protected file responses.

Flare sends `Cache-Control: private, no-store` with content, downloads, signed-URL redirects, and access denials for private and password-protected files, so a CDN or caching proxy that follows origin headers does not store them. Do not add rules that cache `/api/files/` or `/raw` paths regardless of those headers. Public files without a password can be cached: video at `/api/files/{path}` with `public, max-age=31536000`, and thumbnails at `/api/files/{id}/thumbnail` with `public, max-age=31536000, immutable`. When someone makes such a file private or adds a password, purge both paths from your CDN. Flare cannot recall a copy that a cache or browser already holds; browsers keep theirs until it expires or their cache is cleared.

Flare's own scripts, stylesheets and fonts are served from `/assets/` with a content hash in each name and `public, max-age=31536000, immutable`, so a CDN can keep them; an update brings new names, so nothing needs purging. Custom CSS may load Inter by name from `/fonts/inter/`, where the TTF files stay, and `Inter-latin.woff2` and `Inter-other.woff2` keep the addresses Flare 3.1 and 3.2.0 gave them; those are sent `public, max-age=86400`.

Earlier releases sent `public, max-age=31536000` for every video at `/api/files/{path}`, including private and password-protected ones. If a CDN or shared cache sits in front of Flare, purge its cached `/api/files/` paths once after upgrading. Purging the whole prefix is simplest; public content is fetched again on the next request.

For S3, Flare can issue temporary signed object URLs after authorizing access. Those URLs are bearer links until they expire; see [S3 access behavior](/hosting/storage#private-files-and-signed-links).

Every page Flare draws is sent with `Cache-Control: private, no-cache, no-store, max-age=0, must-revalidate`: share pages, password prompts, shared folder pages, their redirects, and every not-found page. A share address ends in the file's name, so a CDN that caches by file extension, as Cloudflare does by default for `.png`, `.mp4`, and similar, sees it as a static file; it still keeps no copy as long as no rule overrides origin headers. If a file stays **not found** after it is made public, see [A file still shows 404 after it was made public](./troubleshooting#file-still-404-after-made-public).

A share link answers by who asks: a browser gets the share page, and a link-preview fetcher such as Discord's gets the file's [embed](/guide/embeds), chosen from its `User-Agent`. Pass the `User-Agent` and `Host` headers through unchanged. Flare sends the fetcher's answer with `Cache-Control: private, no-store` and `Vary: User-Agent`, and the share page itself is never cacheable and also says `Vary: User-Agent`, with `Referer` added for a file in a shared folder, whose page links back to the folder a visitor came from; a rule that caches share links by address alone would serve one visitor's answer to everyone.

Each page and route has one address. A path with a trailing slash or a doubled slash, such as `/dashboard/` or `//USER/FILE.png`, answers `308` with the same path without it, keeping the query string. A proxy rule that adds a trailing slash to Flare's addresses makes a redirect loop. A bot filter that challenges or blocks preview fetchers stops previews from appearing.

Flare uses forwarded client addresses for request throttling and session history. Keep the app port private to the proxy and replace untrusted headers at the edge, as described in [client addresses and rate limits](#client-addresses-and-rate-limits).

## Client addresses and rate limits

Behind a proxy, every connection reaches Flare from the proxy itself, so Flare reads the client address from forwarding headers. Request rate limits, sign-in and email limits, shared-archive limits, login history, and active sessions all use the same address:

1. `X-Real-IP`, when it holds an IPv4 or IPv6 address.
2. Otherwise the first entry of `X-Forwarded-For`.

A client that connects to Flare directly, with no proxy in between, sends no forwarding headers, so Flare gives its request the connection's address as `X-Forwarded-For`. A request that already carries `X-Forwarded-For` keeps it.

Values that are not addresses are skipped. Brackets and ports are removed, so `[2001:db8::1]:443` counts as `2001:db8::1` and `203.0.113.9:51234` as `203.0.113.9`, and an IPv4-mapped address counts as its IPv4 address however it is written, so `::ffff:203.0.113.9`, `::ffff:cb00:7109`, and `0:0:0:0:0:ffff:203.0.113.9` all count as `203.0.113.9`. Other IPv6 addresses are compared in their standard shortest form, so `2001:0db8:0:0:0:0:0:1` and `2001:db8::1` are the same client. Requests that carry no usable address count as one client in each limit, except file password checks, which count them only toward the file's own limit, as [incorrect password attempts](/guide/sharing#incorrect-password-attempts) explains. The in-memory limits described below count them as `127.0.0.1`, together with any request from that address. Their sessions and login history show no address.

Both headers contain whatever your proxy forwards, so configure the edge to **set or overwrite** them, as the Caddy and nginx examples above do. A widely copied nginx line, `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;`, appends the real address to any `X-Forwarded-For` value the client sent, which leaves the client's own value first. Flare reads `X-Real-IP` before `X-Forwarded-For` for that reason: set `X-Real-IP` to `$remote_addr` and never pass a client-supplied one through. Clients that can reach the application port directly can send either header themselves.

- **Railway:** the edge proxy sets `X-Real-IP` to the address that connected to it, which is the client when nothing sits in front of Railway. No setting is needed.
- **A CDN or load balancer in front of your proxy or platform:** the connecting address is the CDN's, so everyone served by one CDN location would share each limit. Either restore the client address at your proxy so it arrives in `X-Real-IP` (for example with nginx's `real_ip` module and the CDN's published address ranges), or set `FLARE_CLIENT_IP_HEADER` to the header your CDN sends, such as `CF-Connecting-IP` for Cloudflare, `Fly-Client-IP` on Fly.io, or `True-Client-IP` where your CDN provides it.

With `FLARE_CLIENT_IP_HEADER` set, Flare reads only that header, using its first entry if it is a list, and ignores `X-Real-IP` and `X-Forwarded-For`. Use it only when every request reaches Flare through that edge and the edge overwrites the header. A request that bypasses the edge could otherwise choose its own address. Requests without the header share one limit. See [configuration](/hosting/configuration#core-environment-variables).

Request rate limits, other than the database-backed sign-in and email limits, are kept in memory by each Flare process and reset when it restarts. Authenticated uploads (`POST /api/files`, `POST /api/files/chunks`, and those of [AI agents](/admin/agents)) are uncapped by default so large folder batches run at full speed, while unauthenticated upload floods remain limited to 30 requests per minute per client IP; set [`FLARE_UPLOAD_RATE_LIMIT`](/hosting/configuration#core-environment-variables) if you want a per-account cap. Separate replicas count separately; the [hosting overview](/hosting/#multiple-replicas-and-serverless-hosts) recommends one.

Earlier versions read the first `X-Forwarded-For` entry before `X-Real-IP` for upload, registration, setup, invite, upload-token, and shared-archive limits, while sign-in, email, and session history read `X-Real-IP` first, and none of them checked that the value was an address. Every limit now uses the order above. With the proxy examples in this guide, both headers carry the same address and nothing changes. Behind a proxy that appends to `X-Forwarded-For` and sets `X-Real-IP`, those limits now follow `X-Real-IP`, so a client can no longer reset them by sending its own `X-Forwarded-For`. Header values that are not addresses no longer become limit keys of their own.

Rolling builds from 20 December 2026 until this fix gave a direct connection no address. Every client that connected directly counted as one client: they shared each rate limit, so one person's failed sign-ins could lock everyone else out, and sessions and login history recorded no address.

## Client addresses in session history

[Active sessions and login history](/guide/account#login-history-and-active-sessions) record client-address and browser information when it is available. The address follows the [rules above](#client-addresses-and-rate-limits); an IP value is not independent proof of identity. Keep the application port private and have the trusted edge replace incoming forwarding headers, as in the examples above. A user-agent string is supplied by the client and can be imitated. Do not infer an exact device or physical location from these fields.

## Browser origin checks

When a browser's session cookie authenticates a change, such as saving settings, uploading or deleting, Flare accepts it only from its own pages. The request's `Origin` must be the origin of `NEXTAUTH_URL`, or the address the app itself listens on: `http://localhost` and Flare's port, which is what you use when you open `http://localhost:3000` directly. With `X-Forwarded-Proto: https` it is `https://localhost:3000`, and an address [`FLARE_LISTEN_HOST`](./configuration#container-and-framework-variables) names, other than a loopback one, takes the place of `localhost`. Behind a proxy that ends TLS, only the first can match, so set `NEXTAUTH_URL` to the exact scheme, hostname and port people use; otherwise every change answers `403` with `Cross-origin requests are not allowed.` Flare never reads the origin from `Host` or `X-Forwarded-Host`. API tokens aren't checked. The [browser-session write rule](/api/authentication#browser-session-writes) has the details. The [MCP server](/api/mcp#browser-clients-and-cors) and the routes [`FLARE_CORS_ORIGINS`](./configuration#cross-origin-browser-access) opens to other sites count the same two origins as Flare's own.

Rolling builds from 20 December 2026 until this fix took the second origin from the request's `Host` header instead: they accepted `http://` and whatever hostname a request named, and refused `https://localhost:3000` behind a TLS proxy on the same machine.

Flare reads `NEXTAUTH_URL` in one place. It must be an `http` or `https` URL without a username or password. Origin checks, passkeys, the default email link address, archive unlock cookies and upload links ignore any other value, and generated screenshot-tool configurations refuse it with `Invalid server URL configuration`.

Earlier builds read it seven ways. Account security accepted only the exact `NEXTAUTH_URL` origin and answered `503` while it was unset; account email also accepted the origin of the email public URL, and failed with an unrelated error when `NEXTAUTH_URL` wasn't a URL. Both now follow the rule above, and only passkeys need `NEXTAUTH_URL`. A value without `http://` or `https://` used to end up in upload links as written.

## CORS and proxies

Configure cross-origin access with [`FLARE_CORS_ORIGINS`](./configuration#cross-origin-browser-access), not proxy rules. Flare answers preflight requests itself and sends CORS headers only on routes where named tokens or anonymous file reads apply. A proxy rule that adds `Access-Control-Allow-Origin` to every response would also expose session-only routes to the listed sites, and one added on top of Flare's produces two values, which browsers reject. Pass `OPTIONS` requests and the `Origin`, `Access-Control-Request-Method` and `Access-Control-Request-Headers` headers through unchanged, as the examples above do.

With a list of origins, file content answers vary by the requesting site and carry `Vary: Origin`. A CDN that caches public videos or thumbnails but ignores `Vary` can then serve one site's answer to another, and the browser refuses it. Either set `FLARE_CORS_ORIGINS=*`, whose answers are the same for every site, or include `Origin` in the CDN's cache key.

## Agent sign-in

While the [MCP server](/admin/agents) is on, AI agents sign in to Flare through the browser. The clients find out how at two addresses that are not under `/api`:

| Path                                                                         | What it is                                           |
| ---------------------------------------------------------------------------- | ---------------------------------------------------- |
| `/.well-known/oauth-protected-resource`, and the same followed by `/api/mcp` | Says which server issues access to the MCP endpoint  |
| `/.well-known/oauth-authorization-server`                                    | Lists the sign-in endpoints, all under `/api/oauth/` |

**Pass both to Flare.** With the Caddy and nginx examples above the whole hostname goes to the application and nothing needs changing. A proxy or platform that answers `/.well-known/` itself, for certificate challenges under `/.well-known/acme-challenge/` or for files of its own, must limit that to the paths it needs and send `/.well-known/oauth-protected-resource` and `/.well-known/oauth-authorization-server` on. A client that gets the proxy's `404` there reports that the server offers no sign-in.

**`NEXTAUTH_URL` is the issuer and must be the address clients use.** Both documents and every endpoint in them are built from it, and Flare issues access for `NEXTAUTH_URL` followed by `/api/mcp` only. A client that reaches Flare through another hostname, an IP address, or another port is sent to `NEXTAUTH_URL` for sign-in and refused, so give people one address and set it exactly: scheme, hostname, and port. Claude on desktop and the web and ChatGPT connect from their vendors' servers, so for them that address has to be reachable from the internet over HTTPS.

Also:

- **Do not cache these answers.** Both documents and every `/api/oauth/` answer carry `Cache-Control: no-store`. A CDN rule that caches them anyway can hand a client a stale address or another client's answer.
- **Leave their CORS headers alone.** Flare answers these routes with `Access-Control-Allow-Origin: *` itself, and their `OPTIONS` preflights. The rule in [CORS and proxies](#cors-and-proxies) applies: a header added at the proxy on top produces two values.
- **Forward the client address.** A client registers itself before its first sign-in, and Flare allows 10 registrations an hour for each [client address](#client-addresses-and-rate-limits) and place a sign-in returns to. Without a forwarded address every client shares one allowance.
- **Allow the sign-in request line.** The browser opens `/api/oauth/authorize` with a query of up to 4,096 characters, and the consent screen's address is shorter than that. nginx's default of 8 KB for a request line, and Caddy's larger one, allow both; a proxy set lower cuts sign-ins off.
- **Do not frame the sign-in pages.** The consent screen at `/auth/connect` and the pages `/api/oauth/authorize` answers with send `X-Frame-Options: DENY` and `Content-Security-Policy: frame-ancestors 'none'` in place of the `SAMEORIGIN` in [security headers](#security-headers), with `Referrer-Policy: no-referrer`. Pass them through.

To check from outside, ask for the metadata and for the challenge the MCP endpoint sends a client without credentials:

```sh
curl -sS https://files.example.com/.well-known/oauth-authorization-server
curl -sS -o /dev/null -D - -X POST https://files.example.com/api/mcp
```

The first answers JSON whose `issuer` is your public address. The second answers `401` with a `WWW-Authenticate` header that names `https://files.example.com/.well-known/oauth-protected-resource/api/mcp`. Both answer `404` with `{ "error": "Not found" }` while the MCP server is off. The [MCP server reference](/api/mcp#sign-in-with-oauth) has the whole flow.

## Passkeys and hostname changes

Passkey registration and sign-in verify the origin and relying-party hostname derived from `NEXTAUTH_URL`. Use the canonical HTTPS hostname in both the environment and the browser. Do not rely on a forwarded `Host` header to select a different passkey origin. Local HTTP localhost is for development; use HTTPS for a deployed instance.

A passkey registered at one hostname cannot sign in at a different hostname. Before moving domains, users who require passkeys must preserve their dedicated passkey recovery codes, or explicitly choose **Allow other sign-in methods** while a passkey still works. Password plus authenticator/recovery code or SSO is a fallback only with that requirement off. After the move, sign in through an allowed method and register new passkeys. Dedicated passkey recovery works with the account's current email and a saved code, keeps the requirement on, and provides five minutes to enroll a replacement key. Keep the previous hostname available during a planned transition when possible, and communicate the cutover before relying on the new host. [Sign-in security](/guide/security) covers account recovery.

## Compression

Flare compresses its pages and JSON answers itself, with gzip, for any client whose `Accept-Encoding` accepts it: share pages, password prompts, shared folders, the app's pages, not-found and error pages, and API answers, each from 1 KiB to 1 MiB. A share page goes from about 15.7 KB to 4.4 KB, and a page of the file list from 8.1 KB to 1.1 KB. Longer answers, such as the listing of a large archive, go out uncompressed. These answers keep a `Content-Length` and say `Vary: Accept-Encoding`. File content is never compressed: raw files, downloads, `/api/files/{path}`, thumbnails, avatars, exports, and archive entries go out as stored.

The app's scripts and styles are stored in the image as Brotli and gzip and go out that way. If your proxy drops `Accept-Encoding`, for example to compress answers itself, Flare sends them unpacked. It unpacks each one once and keeps it in memory; all of them together take less than 4 MB.

Your proxy needs no compression setting for Flare. Caddy's `encode` and nginx's `gzip` leave an answer that already has a `Content-Encoding` as it is. If your proxy compresses file content, those files lose their `Content-Length`; see [downloads show no size or progress](./troubleshooting#downloads-show-no-size-or-progress).

Flare 3.2.0 compressed the same pages but no API answers. Builds of `main` after 3.2.0 that ran on Bun, before this was fixed, sent both uncompressed.

## Security headers

Flare sends these headers on every response. Pass them through unchanged rather than overriding them at the proxy:

| Header                       | Value                                          |
| ---------------------------- | ---------------------------------------------- |
| `X-Content-Type-Options`     | `nosniff`                                      |
| `X-Frame-Options`            | `SAMEORIGIN`                                   |
| `Referrer-Policy`            | `strict-origin-when-cross-origin`              |
| `Permissions-Policy`         | `camera=(), microphone=(), geolocation=()`     |
| `Strict-Transport-Security`  | `max-age=63072000; includeSubDomains; preload` |
| `Cross-Origin-Opener-Policy` | `same-origin`                                  |

Sign-in pages also send `Referrer-Policy: no-referrer` and `Cache-Control: no-store`. The two [agent sign-in](#agent-sign-in) pages, `/auth/connect` and `/api/oauth/authorize`, send `X-Frame-Options: DENY` in place of `SAMEORIGIN`, so not even a Flare page can frame them. File content routes add `Content-Security-Policy: sandbox`, so uploaded HTML, SVG, and other active documents can't run script as Flare; see [file content and access checks](/api/endpoint-inventory#file-content-and-access-checks). Flare doesn't send a site-wide `Content-Security-Policy`. Adding one at the proxy can break pages that rely on inline scripts and styles, including the theme and administrator custom head HTML, and a proxy policy that replaces the file routes' header would remove their sandbox.

`Cross-Origin-Opener-Policy: same-origin` means a Flare page and a page on another site never get a window reference to each other, even when one opens the other. Links between them still work. Builds before this header was added let a page that opened Flare in a new tab keep a reference to it, though Flare's own outgoing links already used `noopener`.

## Verify the public origin

After changing `NEXTAUTH_URL`, recreate the app container and use the final hostname in your browser. Verify:

- Sign-in and sign-out stay on the HTTPS hostname.
- Passkey registration and sign-in succeed on the canonical origin with a disposable account, and a signed-out private window still enforces the device prompt.
- Saving Settings succeeds without an origin error.
- A generated screenshot-tool configuration contains the public URL.
- A large upload succeeds and a video can seek to a later position.
- A private file stays unavailable in a signed-out browser.
- A public image link pasted into a chat app shows its preview. The addresses inside a preview use `NEXTAUTH_URL` when the request names its host; [check what an app is given](/guide/embeds#check-what-an-app-is-given).
- If configured, OIDC returns to `/api/auth/callback/oidc` on this hostname, and account email links use the same public origin.
- If the MCP server is on, `/.well-known/oauth-authorization-server` on this hostname answers JSON whose `issuer` is this address; see [agent sign-in](#agent-sign-in).

Flare's redirects to its own pages, such as a signed-out visitor's to `/auth/login`, send a relative `Location`, so the browser stays on the scheme, hostname and port it used, whatever `Host` the proxy passes. Rolling builds from 20 December 2026 until this fix sent `http://` and the request's `Host` instead, which took signed-out visitors off HTTPS and, behind a proxy that doesn't pass `Host`, to the internal address.
