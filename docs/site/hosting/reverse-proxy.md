---
title: HTTPS and reverse proxies
description: Put Caddy, nginx or Cloudflare in front of Flare, and move Flare to another hostname.
---

# HTTPS and reverse proxies

Give Flare a hostname of its own, like `files.example.com`. Set [`NEXTAUTH_URL`](./configuration#required) to exactly the address people open (`https://files.example.com`) and run `docker compose up -d`.

Flare can't run under a path like `example.com/flare`. It can run on `example.com` itself, but then browsers insist on HTTPS for all your subdomains, for two years.

## Caddy

Caddy gets the HTTPS certificate for you. Add this to your Caddyfile:

```text
files.example.com {
    reverse_proxy 127.0.0.1:3000 {
        header_up X-Real-IP {remote_host}
    }
}
```

Keep the `X-Real-IP` line, here and in nginx. Without it, visitors can fake their IP address to get more password attempts. Behind nginx, one person's wrong passwords can also lock out everyone else. The line only helps if [port 3000 isn't open to the internet](./docker#_3-put-it-on-your-domain).

If Caddy runs in a container on Flare's Compose network, write `flare:3000` instead of `127.0.0.1:3000`, which only gets you a `502` there.

## nginx

You need a certificate first. This block expects it where Certbot puts it:

```nginx
server {
    listen 80;
    server_name files.example.com;
    access_log off;
    return 308 https://$host$request_uri;
}

server {
    listen 443 ssl;
    server_name files.example.com;

    ssl_certificate /etc/letsencrypt/live/files.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/files.example.com/privkey.pem;

    access_log off;
    client_max_body_size 110m;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_request_buffering off;
        proxy_buffering off;
        proxy_read_timeout 300s;
    }
}
```

## Behind Cloudflare or another CDN

Behind Cloudflare, Flare sees Cloudflare's IP address instead of the visitor's (check the [audit log](../admin/audit#what-an-address-means)). Everyone who comes through the same Cloudflare server then shares 100 password attempts every 15 minutes, so a stranger can lock your users out.

To fix that, Flare can read the visitor's address from a header Cloudflare sends. First make sure nobody can reach your server directly, or they can fake that header.

The best way is a [Tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/) to `http://127.0.0.1:3000`. It replaces Caddy or nginx, so close ports 80 and 443. A firewall that only lets in [Cloudflare's addresses](https://www.cloudflare.com/ips/) is weaker: Cloudflare's other customers can come in from the same addresses, and ufw doesn't cover ports that Docker opens.

Then add this under `environment:` of the `flare` service and run `docker compose up -d`:

```yaml
FLARE_CLIENT_IP_HEADER: CF-Connecting-IP
```

On Fly.io the header is `Fly-Client-IP`, and some CDNs use `True-Client-IP`.

Deleting a file doesn't take it off the CDN, where public videos and thumbnails can stay for up to a year. Whenever a public file is deleted, expires, becomes private or gets a password, purge the CDN for Flare's whole hostname.

Never add a rule that caches everything or overrides Flare's `Cache-Control` header, or the CDN may hand out private files.

## Upload size and time limits

Caddy has no size or time limit unless you set one. Cloudflare stops at 100 MB on the Free and Pro plans.

| You upload with         | Size limit you need                                                                                                                         |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| The browser             | 6 MB. Flare sends large files in parts, down to 5 MB if the proxy refuses more.                                                             |
| Agents                  | 68 MB. They send files over 64 MiB in parts.                                                                                                |
| ShareX and most scripts | More than your largest file, which they send in one piece. A script can also [send it in parts](../api/files#upload-a-large-file-in-parts). |

If nginx answers with a `413`, raise `client_max_body_size` (1 MB if you leave it out). The `110m` above fits Flare's [default limit of 100 MB](./storage#limits-and-quotas). For larger files from ShareX and scripts, raise both.

Making or unpacking an archive can take two minutes. nginx normally hangs up after 60 seconds without an answer, which cancels the archive and gets you a `504`. That's what `proxy_read_timeout 300s` is for.

## What the proxy must leave alone

If you only use Caddy or nginx as above, skip to the warning about logs. Other proxies have to pass on `Host` and overwrite `X-Real-IP`, or the header you set above, with the visitor's address.

If you use the [MCP server](../guide/agents#switch-it-on-for-your-instance), let every address that starts with `/.well-known/oauth-` through to Flare, even if your proxy answers `/.well-known/` itself for certificates. To check, open `https://files.example.com/.well-known/oauth-authorization-server`. It should show your address as `issuer`.

| The proxy shouldn't               | If it does                                                                                                                                                                  |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Serve the uploads folder itself   | Anyone can open private files.                                                                                                                                              |
| Set a `Content-Security-Policy`   | If it replaces Flare's own, uploaded HTML and SVG files can run scripts as your site. An extra one can break the theme and your [head HTML](../admin/appearance#head-html). |
| Add trailing slashes              | You get a redirect loop.                                                                                                                                                    |
| Add `Access-Control-Allow-Origin` | Browsers get it twice and block the [web apps you allow](../api/#call-flare-from-a-web-app).                                                                                |
| Block or challenge bots           | Chat apps can't show previews.                                                                                                                                              |

::: warning Access logs contain working secrets
An address can contain a file's password (`?password=…`, once somebody has typed it) or the secret of an invite or a password reset. Agents get links under `/api/mcp/transfer/` that open a file or a whole account's export for 10 to 15 minutes, without signing in.

The nginx block turns the access log off, and Caddy doesn't write one unless you add `log`. If you need one, keep the `/api/mcp/transfer/` links, everything after a `?` and the `Referer` header out of it.

nginx and Caddy still log requests that fail, for example while Flare is stopped. Go through that log before you post it.
:::

## Move to a new domain or hostname

::: warning Passkeys stop working at the new address
That locks out anyone who has turned on **Require passkey to sign in**. Before you move, make sure they have their [passkey recovery codes](../guide/account#you-lost-every-passkey) or choose **Allow other sign-in methods**. If they're already locked out, go back to the old address or let them in through [the database](../admin/roles#get-back-in-through-the-database).
:::

Give your proxy the new hostname, change `NEXTAUTH_URL` and run `docker compose up -d`.

Shared links still use the old hostname, so keep its certificate and redirect it. In Caddy:

```text
old.example.com {
    redir https://files.example.com{uri} 308
}
```

In nginx, put `return 308 https://files.example.com$request_uri;` into the `server` block of the old hostname.

Then change the old address in these places:

- the [redirect URI](../admin/sso#connect-a-provider) at your single sign-on provider
- the [CORS rule](./storage#let-browsers-upload-straight-to-the-bucket) of your bucket
- **Public Flare URL** in the email settings if you've ever saved them, or `FLARE_EMAIL_PUBLIC_URL`

Tell your users too. They have to sign in again and add new passkeys. Scripts need the new address. ShareX and the other tools need a new file ([**Download again**](../guide/screenshot-tools)), and agents have to be [connected again](../guide/agents#connect-your-agent).

To check, sign in, save a setting, upload a large file and open a share link in a private window.
