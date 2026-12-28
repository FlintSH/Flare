---
title: HTTPS and reverse proxies
description: Put Caddy, nginx or Cloudflare in front of Flare, and move Flare to another hostname.
---

# HTTPS and reverse proxies

Give Flare a hostname of its own, because it can't run under a path, and on `example.com` itself it makes browsers insist on HTTPS for all your other subdomains too, for two years. Set [`NEXTAUTH_URL`](./configuration#required) to exactly the address people open, such as `https://files.example.com`, or nobody can save or upload anything in the browser.

## Caddy

Add this to your Caddyfile. If Caddy runs in a container on Flare's Compose network, write `flare:3000` instead of `127.0.0.1:3000`, or you only get a `502`.

```text
files.example.com {
    reverse_proxy 127.0.0.1:3000 {
        header_up X-Real-IP {remote_host}
    }
}
```

Without the `X-Real-IP` line, visitors can send a false IP address and get around limits on password attempts.

## nginx

The certificate paths are Certbot's.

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

Without the `X-Real-IP` line, everybody has the same IP address for Flare. One person's wrong passwords can then lock out all the others, and whoever sends a false address gets around the limit.

## Behind Cloudflare or another CDN

Behind Cloudflare, Flare sees Cloudflare's IP address instead of the visitor's, also in the [audit log](../admin/audit#what-an-address-means). Strangers can lock your users out, because everyone who comes through the same Cloudflare server shares 100 password attempts every 15 minutes, and ten wrong ones for each [protected file](../guide/sharing#passwords).

First make sure that nobody can reach your server past the CDN, otherwise visitors can put any address in its header. With Cloudflare, use a [Tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/) to `http://127.0.0.1:3000`, which replaces Caddy or nginx, and close ports 80 and 443. A firewall that only lets in [Cloudflare's addresses](https://www.cloudflare.com/ips/) is weaker, because its other customers use them too, and ufw doesn't cover ports that Docker opens.

Then add this under `environment:` of the `flare` service and run `docker compose up -d`:

```yaml
FLARE_CLIENT_IP_HEADER: CF-Connecting-IP
```

On Fly.io the header is `Fly-Client-IP`, and some CDNs call it `True-Client-IP`. Flare silently ignores names with underscores.

A CDN can have a public video or thumbnail for up to a year, and browsers can have the thumbnail that long too. After a public file is deleted, expires, becomes private or gets a password, purge everything under `/api/files/` on the CDN. Never let a rule there cache everything or override Flare's `Cache-Control` header, or it may hand out private files.

## Upload size and time limits

nginx refuses requests over 1 MB with a `413` unless you raise `client_max_body_size`. For uploads in the browser 6 MB is enough, because Flare sends parts of 5 MB when more is refused. ShareX, agents and most scripts send a file whole, which means the limit has to be above the largest one. The `110m` above fits Flare's [default limit of 100 MB](./storage#limits-and-quotas). If you need more, raise both.

Cloudflare's limit is 100 MB on the Free and Pro plans. Larger files still go through in the browser, but not from ShareX, and scripts have to [send them in parts](../api/files#upload-a-large-file-in-parts).

nginx also hangs up after 60 seconds without an answer, but making or unpacking an archive can take 120. Hanging up cancels it with a `504`, which is why the block above says 300. Caddy has none of these limits unless you set them.

## What the proxy must leave alone

The blocks above already do all this. With another proxy or rules of your own, pass everything that starts with `/.well-known/oauth-` to Flare, even if your proxy answers `/.well-known/` itself for certificates. Otherwise AI agents say there's no sign-in. With the [MCP server](../guide/agents#switch-it-on-for-your-instance) on, `https://files.example.com/.well-known/oauth-authorization-server` has to show your address as `issuer`.

The proxy also shouldn't:

- add trailing slashes, because Flare redirects to the address without one and the browser goes in circles
- set a `Content-Security-Policy`, because it can break the theme and your [head HTML](../admin/appearance#head-html), and replacing Flare's own lets uploaded HTML and SVG files run scripts as your site
- add `Access-Control-Allow-Origin`, because Flare sends it to the [web apps you allow](../api/#call-flare-from-a-web-app) and browsers refuse an answer with two
- serve the uploads folder itself, because only Flare checks who may open a file
- compress downloads, or browsers can't show their size or progress
- block or challenge bots, or chat apps can't show previews

::: warning Access logs contain working secrets
The password of a file is in the address as `?password=…` once somebody has entered it. Invites and password resets have their secret there too, and agents' links under `/api/mcp/transfer/` open a file or a whole account's export for 10 to 15 minutes without signing in. The nginx block turns the log off, and Caddy writes none unless you add `log`. If you need one, leave out those links, everything after a `?` and the `Referer` header. Both still log requests that fail, for example while Flare is stopped, so go through the error log before you post it.
:::

## Move to a new domain or hostname

::: warning Passkeys stop working at the new address
Everybody who has turned on **Require passkey to sign in** is locked out unless they have their [passkey recovery codes](../guide/account#you-lost-every-passkey) or choose **Allow other sign-in methods** before you move. Afterwards, only [the database](../admin/roles#get-back-in-through-the-database) lets them in.
:::

Give your proxy the new hostname, change `NEXTAUTH_URL` and run `docker compose up -d`. Then:

- Redirect the old hostname, because shared links still use it. It needs its certificate for that. In Caddy, write this, and in nginx `return 308 https://files.example.com$request_uri;` in the `server` block of the old one.

  ```text
  old.example.com {
      redir https://files.example.com{uri} 308
  }
  ```

- Add the new [redirect URI](../admin/sso#connect-a-provider) at your single sign-on provider.
- Add the new address to your bucket's [CORS rule](./storage#let-browsers-upload-straight-to-the-bucket).
- Change **Public Flare URL** in the email settings, which still has the old address if you've ever saved them, or `FLARE_EMAIL_PUBLIC_URL`.

Tell everybody to sign in again, add new passkeys, change the address in their scripts, use [**Download again**](../guide/screenshot-tools) for ShareX and other tools, and [connect their agents again](../guide/agents#connect-your-agent).

To check, sign in, save a setting, upload a large file and open a share link in a private window.
