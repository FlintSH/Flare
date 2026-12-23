---
title: Authentication & scopes
description: Create, restrict, rotate, and troubleshoot Flare API tokens.
---

# Authentication & scopes

With `tokens.manage`, create one named API token for each script or service in **Profile → Integrations**. Give it only the permissions it uses. You can revoke a connection without interrupting your other tools.

An AI agent usually needs no token: it [signs in through your browser](/guide/agents), and you choose its permissions on the screen Flare shows. Create a [token for an agent](#tokens-for-agents) only when its client cannot sign in, or when you want its access to end on a date you set.

A token works with the REST API, with the [MCP server](./mcp) that agents connect to, or with both, depending on its scopes. The [scope reference](#scope-reference) says which.

## Create a token

1. In **Profile → Integrations**, choose **New connection** in the **Connections** card. **API token** is selected. Enter a **Name** of 1–80 characters that identifies the machine, service, or purpose.
2. Under **Allowed actions**, **Upload files** is ticked to start (when your role allows uploading); keep or untick it and select the other scopes the token uses from the table below. The form offers a scope only while your role allows at least one of its operations, as listed in [Scopes and account roles](#scopes-and-account-roles). For example, `urls:write` appears with either `links.create` or `links.delete`. While the instance's [MCP server](/admin/agents) is on, the form also has an **Agent access** box; checking it adds the scopes only agents use and groups the list under **Files**, **Short links**, and **Account**. See [tokens for agents](#tokens-for-agents).
3. While **Upload files** is selected, **Upload settings** shows the same chips as the Upload page, starting with **Default**. Leave them as they are to let each request choose, or pick a profile or change a chip to fix what this token's uploads get. See [upload settings on a token](#upload-settings-on-a-token).
4. Review **Token expires**, which starts at **In 90 days**. Choose **In 30 days**, **In 90 days**, **In 1 year**, or **Never**; Never keeps the token active until it is deleted.
5. Choose **Create token** and save the displayed `flr_…` secret in your tool's secret store.

The full value is shown once. Flare stores a hash rather than the recoverable token. If you lose it, open the token and choose **Replace token**. Each account can have **50 active named tokens**; creating one more is refused with `Delete a connection you no longer use before creating another (limit 50).` Expired and revoked tokens do not count toward that limit. Token and webhook changes for one account run one at a time, so concurrent requests cannot exceed it.

An agent that you gave **Manage tokens and webhooks** can [create and change tokens for you](./mcp#api-tokens-webhooks-and-agents). Such a token can do no more than the agent itself, and it is never one for another agent.

**Connections** lists the latest 100 token records together with agents that signed in. Each token row shows its name, its kind (**API token**, **Agent token**, or the screenshot tool it was made for), the scopes it can still use with your current role, when it was last used and when it expires, and, for a token that can upload, one line saying what its uploads get (for a role without `uploadProfiles.manage`, a profile-bound token shows the profile's name, such as **Screenshots profile**, and offers **Use the Default** in **Edit connection** to switch it back to the Default). A revoked or expired token is marked **Revoked** or **Expired**. Selecting a live or expired token opens **Edit connection**; a revoked one can only be deleted.

### Change a token

**Edit connection** changes a token's name, its **Allowed actions**, its **Upload settings**, and when it expires. The secret stays the same, so nothing that already holds it needs updating. **Save** applies the change to the token's next request. These limits apply:

- **An administration scope is granted only when a token is created.** Adding one is refused with `"<scope name>" can only be granted when a token is created. Remove it, or create a new token.`, for example `"View administration" can only be granted when a token is created. Remove it, or create a new token.`
- **A token with an administration scope cannot expire later.** Moving its date later, or to **Never**, is refused with `A token with administration permissions cannot have its expiration moved later. Choose an earlier date, or create a new token.` The form offers no later choice and says **You can’t extend a token with administration permissions.**
- **An expired token comes back when it gets a later date**, and then counts toward the limit of 50 again. A revoked token cannot come back.
- **A screenshot tool's token keeps exactly `files:upload`.** Changing its scopes is refused with `A screenshot tool connection only uploads files, so its permissions cannot change.`
- **Upload settings need `files:upload`.** Removing the scope while the token keeps settings or a profile is refused with `Enable the upload scope to give this token upload settings.` or `Choose one of your upload profiles and enable the upload scope.` Clear the settings in the same change.

## Send a token

```http
Authorization: Bearer flr_YOUR_TOKEN
```

```sh
curl --fail-with-body \
  -H "Authorization: Bearer $FLARE_TOKEN" \
  "$FLARE_URL/api/files?limit=10"
```

For that listing request, the token needs `files:read`. Authentication schemes are case-insensitive (`Bearer` and `bearer` work); the secret itself is case-sensitive. Tokens belong in the header, not in the URL.

A named `flr_` bearer token uses its own authority even if browser cookies accompany the request. A signed-in administrator's cookie does not add permissions to a named token on these routes. Scripts, servers and command-line clients can call Flare as shown. A web app running in a browser on another site also needs the instance to allow its origin; see [call Flare from a web app](#call-flare-from-a-web-app). The docs builder does not act as an authenticated proxy to your instance.

## Call Flare from a web app

Browsers refuse to let a page read answers from another site unless that site allows it with CORS headers. Flare sends none by default, so a web app on its own origin, such as a PWA at `https://app.example.com` or a dev server at `http://localhost:5173`, gets `TypeError: Failed to fetch` and a CORS error in the console, even with a valid token. The same request from `curl` works.

The instance operator turns cross-origin access on with [`FLARE_CORS_ORIGINS`](/hosting/configuration#cross-origin-browser-access) and restarts Flare:

```sh
FLARE_CORS_ORIGINS=https://app.example.com,http://localhost:5173
```

Then the app sends a named token in the `Authorization` header, as any client does:

```js
const flare = 'https://files.example.com'
const token = 'flr_YOUR_TOKEN' // from the person using the app, never hardcoded

const response = await fetch(`${flare}/api/files?limit=10`, {
  headers: { Authorization: `Bearer ${token}` },
})
if (!response.ok) throw new Error((await response.json()).error)
const { data } = await response.json()

// File content follows the file's own access rules, not the token,
// so this works for public files.
const bytes = await fetch(`${flare}/api/files/${data[0].id}/download`)
const blob = await bytes.blob()
```

What other sites can reach:

- **Every method a named token can call**, listed in the [scope reference](#scope-reference). The token's scopes and its owner's role permissions apply exactly as they do elsewhere. Browsers send a preflight `OPTIONS` request first; Flare answers it for these routes and caches it in the browser for 10 minutes.
- **File content for anonymous visitors**, with `GET` and `HEAD`: `/{userUrlId}/{filename}/raw`, `/{userUrlId}/{filename}/direct`, `/api/files/{path}`, and `/api/files/{id}/download`, `/thumbnail` and `/ocr`. Public files work, password-protected ones with the `password` query value. Private files stay unavailable to other sites: named tokens [don't unlock file content](./endpoint-inventory#file-content-and-access-checks), and a page can't read an answer that Flare's session cookie authorized.
- **Response headers** an app needs: `Retry-After` on API routes, and `Accept-Ranges`, `Content-Disposition` and `Content-Range` on file content.

What stays on Flare's own pages:

- **The session cookie never works for another site.** Flare doesn't send `Access-Control-Allow-Credentials`. A request without `credentials: 'include'` carries no Flare cookie and answers `401`. With it, a browser can still send the cookie, for example between two ports of `localhost` or two subdomains of one site, but it won't let the page read the answer, and a change the cookie authorizes is refused with `403` by the [browser-session write rule](#browser-session-writes). Such a `GET` does reach Flare, so it can count a file view, as an `<img>` tag on that page already could. A signed-in person visiting a hostile page doesn't let it read their files or act as them.
- **Routes named tokens can't call** get no CORS headers, whatever the setting: account settings, organization, tags, folders, file changes, invites, roles, audit and the rest of the [endpoint inventory](./endpoint-inventory). The legacy upload token works from another site only on the named-token routes it can also call, such as uploads.

The token sits in the app's storage in the visitor's browser, where any script the app runs can read it. Create a separate token for the app with only the scopes it uses, set an expiration, and delete it in **Profile → Integrations** if the app or device is lost.

On S3 storage, `/api/files/{id}/download` redirects to a signed storage URL, and the browser follows it. The bucket needs its own CORS rule for the app's origin to read that answer; Flare's setting doesn't reach the bucket. The same applies to presigned chunk part URLs, as [chunked uploads](./files#optional-send-parts-directly-to-s3) describe. Builds before this setting existed sent no CORS headers, so browser apps on other sites could not use the API at all.

## Browser-session writes

Flare's own pages call these routes with the browser's session cookie (`next-auth.session-token`, or `__Secure-next-auth.session-token` when `NEXTAUTH_URL` uses HTTPS). Upgrading keeps the exact encrypted JWE cookie format, `NEXTAUTH_SECRET` key derivation, and `NEXTAUTH_URL` configuration, so already signed-in browsers stay authenticated across restarts and upgrades. A browser also attaches that cookie to requests other pages send, so a request the cookie authenticates that changes something, with any method except `GET`, `HEAD` and `OPTIONS`, must come from Flare's pages:

- Its `Origin` header must be the origin of `NEXTAUTH_URL`, or the address the app itself listens on, such as `http://localhost:3000` in development. Neither comes from the request's `Host`; [browser origin checks](/hosting/reverse-proxy#browser-origin-checks) has the exact rule. A request without an `Origin` header, such as one a script sends, passes. A browser request marked `Sec-Fetch-Site: cross-site` doesn't. Otherwise the answer is `403` with `Cross-origin requests are not allowed.`
- A JSON body must be sent as `Content-Type: application/json`, and an image upload as `multipart/form-data`. Another type answers `415`, such as `Use application/json.`

Named tokens and the legacy upload token are never checked this way, because a browser doesn't attach them on its own. Send their JSON as `application/json` all the same, as the examples here do. A named token's `lastUsedAt` timestamp is written on first use and then refreshed at most once every 60 seconds during active traffic, matching browser session activity tracking.

Earlier builds skipped the origin check on `POST /api/files`, `POST /api/files/chunks`, `POST /api/files/chunks/{uploadId}/complete`, `POST /api/files/{id}/expiry`, `POST /api/urls` and `POST /api/profile/upload-token`, and read their JSON whatever type it was sent as. A page on another subdomain of the same site could therefore upload files, create short links, schedule expirations or replace the upload token in a signed-in visitor's account. They also checked the origin and type of legacy-token requests to the folder and tag routes, which now accept those like other token requests.

## Scope reference

| Scope                | Name in the token form     | Works with       | What it allows                                                                                                                                                                                                                                                                                                        |
| -------------------- | -------------------------- | ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `files:upload`       | Upload files               | REST API and MCP | REST: `POST /api/files`; `POST`, `GET`, `PUT /api/files/chunks`; `GET`, `PUT /api/files/chunks/{uploadId}/part/{partNumber}`; `POST /api/files/chunks/{uploadId}/complete`; `GET`, `DELETE /api/files/chunks/{uploadId}`. MCP: upload files and create pastes, and with `files:content`, extract and create archives. |
| `files:read`         | Read files                 | REST API and MCP | REST: `GET /api/files`; `GET /api/files/types`; `GET /api/files/timeline`. MCP: search, list, and count files, and list folders and tags.                                                                                                                                                                             |
| `files:content`      | Read file contents         | MCP              | Read text, see images and the text in them, look inside archives, and get download links, private files included. With `files:read`, get one URL for any number of files.                                                                                                                                             |
| `files:organize`     | Organize files             | MCP              | Create, rename, and remove folders and tags, rename, move, and tag files, and schedule or cancel an expiry. With `files:upload`, keep the folders of an upload.                                                                                                                                                       |
| `files:share`        | Change sharing             | MCP              | Change files' visibility and passwords, create or revoke folder links, and schedule an expiry that makes files private, on a file or, through account settings and upload profiles, for later uploads. Also needed to make later uploads public through an upload profile.                                            |
| `files:delete`       | Delete files               | MCP              | Delete files permanently, and schedule an expiry that deletes them, on a file or, through account settings and upload profiles, for later uploads.                                                                                                                                                                    |
| `urls:read`          | Read short links           | REST API and MCP | REST: `GET /api/urls`. MCP: list short links.                                                                                                                                                                                                                                                                         |
| `urls:write`         | Manage short links         | REST API and MCP | REST: `POST /api/urls`; `PATCH` and `DELETE /api/urls/{id}`. MCP: create, redirect and delete short links.                                                                                                                                                                                                            |
| `account:write`      | Change account settings    | MCP              | Change the account's display name, vanity ID, default upload settings, theme, link embed, and avatar, and create, change, and delete upload profiles. Never the email address, the password, or anything else about signing in.                                                                                       |
| `integrations:write` | Manage tokens and webhooks | MCP              | Create, change, and delete API tokens and webhooks, and disconnect agents. A token made this way holds no scope the connection lacks, and never `mcp`. Adding a webhook, changing its address, or turning it on also needs `files:read`. A new secret is answered as a [one-time URL](./mcp#one-time-secrets).        |
| `invites:write`      | Manage invites             | MCP              | List, create, and revoke invite links, as far as the role's `invites.create` and `invites.manage` allow. Giving an invite roles also needs `admin:users`.                                                                                                                                                             |
| `admin:read`         | View administration        | MCP              | Administration scope. List and read users and roles, read the instance settings with every secret hidden, check for updates, see the instance's status, and search the audit log.                                                                                                                                     |
| `admin:users`        | Manage users and roles     | MCP              | Administration scope. Create, change, and delete users and roles, sign users out, and give invites roles. Never a password, an email address, or a key permission.                                                                                                                                                    |
| `admin:content`      | Moderate content           | MCP              | Administration scope. With the `account` argument, list, read, change the sharing of, and delete another account's files, and list and delete its short links.                                                                                                                                                        |
| `admin:settings`     | Change instance settings   | MCP              | Administration scope. Registration and invite limits, storage and quotas, the footer credit, OCR and visual search with their indexing, the classic theme, the email policy without the SMTP connection, test emails and failed ones, and the appearance studio with the logos and the favicon.                       |
| `mcp`                | Agent access               | MCP              | Marks the token as one an agent may use: the MCP endpoint accepts no named token without it. By itself it allows only `get_account`. An agent that signs in never holds it and does not need it.                                                                                                                      |

**Works with** says where Flare honors a scope. The REST API does not honor a scope marked **MCP**: a token holding `files:delete` still cannot delete a file through `DELETE /api/files/{id}`, and one holding `files:content` still cannot download a private file through `/api/files/{id}/download`. Likewise, `account:write` does not open `PUT /api/profile` or the upload profile routes to a token, and `integrations:write` does not open `/api/integrations`. Those scopes take effect only through the [MCP tools](./mcp#authorization-matrix). In the other direction, a token works on the MCP endpoint only while it carries `mcp`, so the tokens your scripts already use cannot drive an agent.

An agent that [signs in through the browser](./mcp#sign-in-with-oauth) is granted scopes from this same table, every one except `mcp`, on the consent screen. Its access token is not a named token: it works on the MCP endpoint only, and the REST API answers it with `401` whatever scopes it holds.

The four **administration scopes**, `admin:read`, `admin:users`, `admin:content`, and `admin:settings`, exist only while an administrator has turned on [administration through MCP](/admin/agents#administration-through-mcp). While it is off, no token or sign-in can be given one, and a credential that holds one cannot use it. Turning it off takes them away from every token and connection for good. No preset includes them, and neither does `invites:write`.

Scopes are independent. `files:upload` does not include listing, and `urls:write` does not include listing. Select both relevant scopes when a service needs both capabilities. Some MCP tools need several: extracting and creating archives need `files:content` and `files:upload`, one URL for many files needs `files:read` and `files:content`, and the account export needs `files:read`, `files:content`, and `urls:read`, which is every read scope.

The `{uploadId}` and `{id}` path segments in these routes accept letters, digits, `_`, and `-`, which covers every ID Flare returns. A path whose ID contains any other character is outside the allowlist: a named token gets `401`, and a browser session or the legacy upload token gets `403`.

`files:read` returns your file metadata, including private files. It does **not** authorize private file downloads, thumbnails, or OCR routes. Those use the file's sharing rules and browser session. `files:upload` also covers `/api/files/chunks/{uploadId}`: `GET` lists the parts of an unfinished chunked upload, so a client can resume it, and `DELETE` cancels it.

Over the REST API, named tokens do not authorize the following operations, whatever their scopes:

- Creating, changing, rotating, or removing tokens, connecting screenshot tools, managing webhooks, or retrieving the account upload token.
- Enrolling or disabling two-factor authentication, replacing recovery codes, or registering/managing passkeys.
- Editing accounts, server settings, branding, email policy, or users.
- Creating or editing upload profiles, folders, or tags.
- Deleting files or editing existing files' visibility, passwords, or expiration.
- Using owner-library archive routes to browse, download entries, extract, or create archives; these require the owner's browser session. Separate share-page browsing and entry downloads use file visibility/password checks and reject bearer headers too.

This remains true when the token's owner is an administrator. See [all route boundaries](./endpoint-inventory) if you are investigating a request used by the dashboard.

An agent connected through the MCP server can do more, as far as the scopes above that work with MCP allow: organize, share, and delete its owner's files, work with archives, change account settings and upload profiles, manage API tokens, webhooks, and invites, and, where the instance allows administration, manage users, roles, other accounts' content, and instance settings. It never sees or replaces the account upload token, makes a token for an agent, changes anyone's email address, password, two-factor authentication, or passkeys, grants a [key permission](/admin/roles#key-permissions), or changes custom code, the SMTP connection, or sign-in settings. The [MCP coverage table](./mcp#what-mcp-covers-of-the-http-api) has the whole boundary.

### Tokens for agents

An agent normally [signs in through the browser](/guide/agents#connect-your-client) and holds no named token. Such a connection is a row of **Connections** without a token behind it. It does not count toward the limit of 50 tokens (an account can have 50 signed-in agents besides); selecting it opens **Edit permissions**, where **Disconnect** ends it.

For a client that cannot sign in, choose **New connection → AI agent → Manual setup → Use a token instead** in **Profile → Integrations**. It creates a token with **Agent access** and the actions you pick, and shows the setup for your client; [Connect an agent](/guide/agents#use-a-token-instead) walks through it. You can also check **Agent access** on an **API token**, which then shows the scopes that only agents use. Both appear only while an administrator has the [MCP server turned on](/admin/agents), and both make ordinary named tokens: they count toward the limit of 50, expire and are deleted the same way, and are listed as **Agent token**.

<div style="max-width: 512px; margin-inline: auto">
<Screenshot src="/screenshots/agents/new-token-agent-access.webp" alt="New connection dialog on API token with Agent access checked, which adds Read file contents, Organize files, Change sharing and Delete files to the Files group beside Upload files and Read files, above a Short links group, an Account group with Change account settings, Manage tokens and webhooks and Manage invites, and an Administration group with View administration, Manage users and roles, Moderate content and Change instance settings under a warning about access to other accounts and the instance, then the Upload settings chips starting with Default, and Token expires" caption="Checking Agent access adds the scopes only agents use and groups the list. The Administration group appears only while administration through MCP is on, for a role that can use it." />
</div>

Flare applies these rules when a token for agents is created, each with a `400` and a message that names the scopes:

- **The MCP server must be on.** Otherwise: `The MCP server is turned off on this instance, so tokens cannot have Agent access.`
- **A scope that works only with MCP needs Agent access on the same token**, since it would do nothing without it.
- **Every scope must be one your role can use now.** A token cannot be given `files:delete` while your role lacks `files.delete`, for example. Flare re-checks your current role permissions inside the transaction under the shared role lock rather than relying on a pre-request session snapshot, so a concurrent role change takes effect immediately.
- **An administration scope needs administration through MCP to be on.** Otherwise the message begins `Administration through MCP is turned off on this instance, so agents cannot have` and names the scopes.
- **A token with an administration scope must expire within 90 days.** **Never**, or a later date, is refused with `A token with administration permissions must expire within 90 days. Choose an earlier expiration date.` The form keeps to this by itself: while an administration permission is ticked, **Token expires** says **Tokens with administration permissions must expire within 90 days.**, **In 1 year** and **Never** are unavailable, and a longer choice moves to **In 90 days**. Untick them all and the earlier choice comes back.

<div style="max-width: 490px; margin-inline: auto">
<Screenshot src="/screenshots/agents/token-administration-expiry.webp" alt="Lower part of the New connection dialog on API token: the Administration group with View administration ticked and Manage users and roles, Moderate content and Change instance settings unticked, the Upload settings chips with the profile chip reading Default, Token expires set to In 90 days with the note Tokens with administration permissions must expire within 90 days, and Cancel and Create token buttons" caption="1 year had been chosen; ticking View administration moved it to 90 days." />
</div>

A token made only of REST scopes is created exactly as before. Turning the MCP server off later keeps tokens and their scopes; the MCP endpoint stops answering, and the token's REST scopes keep working.

## Scopes and account roles

A scope restricts the token; it does not grant a permission missing from the owner's current [roles](/admin/roles). Every request must satisfy both checks. For the REST API:

| Token operation                     | Named-token scope | Current account permission |
| ----------------------------------- | ----------------- | -------------------------- |
| List files, MIME types, or timeline | `files:read`      | `files.read`               |
| Upload, upload parts, or finalize   | `files:upload`    | `files.upload`             |
| List short links                    | `urls:read`       | `links.read`               |
| Create a short link                 | `urls:write`      | `links.create`             |
| Delete an owned short link          | `urls:write`      | `links.delete`             |

MCP tools follow the same rule with their own table, the [authorization matrix](./mcp#authorization-matrix).

`tokens.manage` controls issuing, changing, rotating, and deleting credentials, including tokens for agents, and signing agents in: the consent screen refuses an account without it, and so do **Edit permissions** and **Disconnect**. Removing it alone does not disable already-issued named tokens, agents that already signed in, or the legacy upload credential while the owner still holds the required operation permissions. Revoke/rotate the credential or remove its operation grants to stop its use.

Everyone initially grants these personal capabilities. A role change can revoke them on the next request without waiting for token expiration. Granting the permission again restores the authority of an otherwise valid token; revoke it too if it should never be used again. Administrator satisfies account permission checks but does not expand a named token's selected scopes or supported routes.

Additional operation rules still apply: without `files.share`, new uploads become private; without `folders.manage` or `tags.manage`, uploads targeting a folder or applying tags are rejected, including options inherited from a profile. An expiring upload also needs `files.delete` for a deletion action or `files.share` for a make-private action, including inherited expiration. Token [upload settings](#upload-settings-on-a-token), ownership, verification, size, and storage limits remain in force. Over the REST API, roles and account administration remain browser-session-only even when the token owner can administer the instance; the administration scopes work only through [MCP tools](./mcp#administration).

## Upload settings on a token

A token that can upload can carry **Upload settings**: a profile to start from, settings of its own, or both. Its uploads then always use them, whatever the script sends. For example, an “Internal screenshots” profile can make files private, randomize URL names, and set a one-week lifetime; a screenshot token bound to it cannot publish a file. A token left on the Default carries nothing and lets each request choose, as tokens always did.

Each upload starts from Flare's defaults and applies these layers in order, each overriding the one before:

1. The account's own upload settings: whether file URLs are randomized, and the default expiration with its action.
2. One upload profile: the one the token is bound to, else the one the request names with `X-Upload-Profile`, else the account's default profile.
3. The token's own settings.
4. What the request states, such as a `visibility` field or the `X-Upload-Folder` header. On a token with upload settings, a request may only repeat what they already say.

A token has upload settings when it is bound to a profile or has settings of its own. With either:

| The request                                                                              | Bound to a profile                                         | Settings of its own only                                                                                                            |
| ---------------------------------------------------------------------------------------- | ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Names no profile                                                                         | Uses the bound profile.                                    | Uses the account's default profile, if there is one, under the token's settings.                                                    |
| Names another profile, or `none`                                                         | `403` `This token is restricted to its upload profile.`    | `403` `This token cannot override its upload settings.` Naming the default profile, or `none` when there is no default, is allowed. |
| States visibility, expiration length or action, naming, share style, or tags differently | `403` `This token cannot override its upload profile.`     | `403` `This token cannot override its upload settings.`                                                                             |
| Sends `expiresAt`, including `null`                                                      | `403` `This token cannot override its profile expiration.` | `403` `This token cannot override its upload settings.`                                                                             |
| Names a different folder, or `none`, while the settings name a folder                    | `403` `This token cannot override its upload profile.`     | `403` `This token cannot override its upload settings.`                                                                             |
| Repeats a value the settings already give                                                | Allowed.                                                   | Allowed.                                                                                                                            |

The folder is fixed only while the settings name a folder that still exists and the role may file uploads into (`folders.manage`). When they name none, a request may choose any of the account's folders. A token whose own settings say no folder (`"folderId": null`) uploads unfiled even where its profile names a folder, and a request may still choose one. Upload passwords are never saved settings: a request can still set one. Avoid sending option fields to a token with upload settings: send the file and let the settings decide. [Upload files](./files#upload-options) explains each option.

New uploads use the profile's current settings. Chunked uploads keep the settings in force when they start. A bound token can only reach chunked upload sessions started with its profile; another answers `403` `This token cannot access this upload profile.` The same rules hold on the [MCP server](./mcp#account-settings-and-upload-profiles) for a token with Agent access.

### Bind uploads to a profile

Choose the profile in **Upload settings** when you create or edit the token. The token must include `files:upload`, and the profile must belong to the same account; otherwise the change is refused with `Choose one of your upload profiles and enable the upload scope.` Change a setting after choosing the profile to add settings of the token's own over it.

A bound token that has Agent access stays bound through the [MCP server](./mcp#account-settings-and-upload-profiles): the files its archive calls create are published with the profile, and it cannot create, change, or delete upload profiles or change the account's default upload settings, even when it holds `account:write`. Otherwise it could rewrite the settings it uploads with. The same holds for a token with settings of its own.

### When a profile, folder, or tag goes away

- **Deleting a profile** hands its settings to every token bound to it, in the same change, whether the token is live, expired or revoked. Each token is no longer bound to a profile and keeps the profile's settings as its own, with any settings it already had over them, so its uploads do not change. Where the profile left a setting to the account and the account's default profile sets it, the token keeps the account's own value. It still has upload settings, so it never becomes a token that lets the request choose: a request that names the deleted profile, or states a setting differently, gets `403` `This token cannot override its upload settings.`
- **Deleting a folder or tag** takes it out of every profile and every token's settings. Uploads that relied on the folder are unfiled.
- **A saved folder that no longer exists** is ignored rather than failing every upload, and so is one while the owner's role lacks `folders.manage`. A request that names a missing folder gets `404` `Folder not found.`

Each token row in **Connections** says what its uploads get now, after these changes.

### Tokens made before upload settings

Tokens created before upload settings existed have none, unless they were bound to a profile, and keep uploading exactly as before. A token bound to a profile that an earlier version of Flare deleted still points at it: its uploads fail with `404` `Upload profile not found.`, and **Edit connection** says **Its upload profile was deleted, so uploads fail. Save to upload with the settings below.** Saving gives it settings of its own.

## Screenshot tool connections

**New connection** also offers **ShareX**, **iTake**, **Flameshot**, **Spectacle**, and **Bash script** to a role with `files.upload` and `tokens.manage`. Each creates a named token with exactly `files:upload` that never expires, remembers which tool it is for, and downloads the tool's file with the secret inside. Its **Upload settings** are stored on the token, so the file names no profile and the [rules for token settings](#upload-settings-on-a-token) apply. With nothing chosen, its uploads follow the account's default profile, like any token without settings.

Each connection counts toward the limit of 50 and appears in **Connections** under the tool's name. **Edit connection** changes its name and upload settings; the downloaded file keeps working. **Download again** makes a new file with a new secret, and the old file stops working. **Delete** stops the file at once. A connection for a tool this version of Flare has no setup for cannot be downloaded again: `rotate-token` answers `400` `This connection is for a screenshot tool this version of Flare does not know, so its file cannot be downloaded again. Delete it and connect the tool again.` Over the API these are the `connect-tool`, `update-token`, `rotate-token`, and `delete-token` commands of `POST /api/integrations`, which need the browser session like every command there.

## Named tokens and the account upload token

Flare also has an older account-wide upload token. Configurations downloaded before each tool had its own connection, and anything that still calls `/api/profile/sharex`, `/itake`, `/flameshot`, `/spectacle`, or `/bash` for a file, upload with it. Those routes keep working and still return files that carry the account upload token. In **Profile → Integrations**, a role that can connect screenshot tools finds it under **Older setups → Account upload token**, with **Copy token** and **Replace token**. Replacing it stops every tool set up with the current value until you connect it again or paste in the new token; the connections in the list keep working.

`GET /api/profile/upload-token` returns `{ "uploadToken": "…" }`, and `POST` replaces the token and returns the new one. Both answer with `Cache-Control: private, no-store`, like the generated configurations, so browsers and shared caches don't keep the credential; earlier versions sent no caching header. A password reset replaces the token too when the administrator turned on **Rotate upload tokens after a password reset**.

The legacy credential is accepted by the shared account authentication helper and does not have the named-token scope allowlist. Its supported route surface is therefore broader than `files:upload` on routes that use that helper, but current role permissions still restrict each request. It still does not satisfy routes that explicitly require a browser session or an administrator session. Prefer scoped named tokens for new custom integrations.

## Two-factor authentication and passkeys

[Account sign-in security](/guide/security) protects interactive browser sign-in. API tokens and the legacy upload credential continue working without a code or passkey ceremony; enabling two-factor authentication or **Require passkey to sign in** does not revoke them or add an interactive step. A passkey requirement blocks password and SSO browser sign-in but preserves integrations under their existing permissions. Review existing integrations and revoke/rotate any credential you no longer trust.

Security management requires a browser session and fresh identity proof. Neither named tokens nor the legacy upload credential can authorize those endpoints. The [session security contract](./security) documents their separate boundaries. The named-token OpenAPI document and request builder intentionally keep their existing supported operations.

## Rotate or revoke a token

To rotate a token, open it in **Profile → Integrations** and choose **Replace token** (**Download again** for a screenshot tool). Flare shows a new secret once, and the old one stops working as soon as the change is saved; the name, scopes, upload settings, and expiration stay. Update the tool's stored credential right away. If the tool cannot be updated at once, create a replacement token instead, switch the tool to it, and then delete the old one.

**Delete** in **Edit connection** deletes the token. Deletion takes effect on subsequent authentication. The API also has `revoke-token`, which keeps a revoked row in the list until `delete-token` removes it. Upload finalization also checks whether a named token expired or was revoked while bytes were being transferred. Rotating, revoking, or removing a token that has Agent access disconnects its agent on the next call and ends the [upload and download URLs](./mcp#transfer-urls) it was given. Where an agent made the token, a [one-time URL](./mcp#one-time-secrets) that nobody has opened yet ends too. An agent that signed in has no token to rotate: its client renews its own access, and [**Disconnect**](/guide/agents#manage-connected-agents) ends it.

The last-used timestamp is best-effort activity metadata, not a full audit log. Never put bearer tokens into a public repository, a screenshot, a URL, or a support report. A token is a credential even when it can only upload.

## Troubleshoot a 401 or 403

| Symptom                                                             | What to check                                                                                                                                                                                                                                                                                                            |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `401 Unauthorized` on every request                                 | Confirm the complete token, header, instance URL, expiration, and revocation status. Make sure your reverse proxy forwards `Authorization`.                                                                                                                                                                              |
| Upload works but listing returns `401`                              | Add `files:read` by creating a replacement token with the required scopes.                                                                                                                                                                                                                                               |
| Named token works on files but not account settings                 | The route is outside the named-token allowlist. Use the dashboard for account administration.                                                                                                                                                                                                                            |
| A previously working account loses API access                       | Check whether the administrator now requires email verification. A user who must verify their email cannot use named or legacy token authentication until eligible again. Also check current role grants: removing an operation’s permission stops both kinds of token.                                                  |
| `403` says you lack permission                                      | Ask the administrator to review the owner’s current role grants. Token scope alone does not grant account authority.                                                                                                                                                                                                     |
| `403` says the token cannot override its upload profile or settings | The token has [upload settings](#upload-settings-on-a-token) and the request states something different, names another profile or folder, or sends `expiresAt`. Stop sending those fields, or change the token's **Upload settings** in **Edit connection**.                                                             |
| A web app on another site gets `Failed to fetch`                    | The instance hasn't allowed the app's origin. Ask the operator to add it to [`FLARE_CORS_ORIGINS`](#call-flare-from-a-web-app), written exactly as the browser sends it, such as `http://localhost:5173`. Session-only routes never work from another site, and a page can't read answers the session cookie authorized. |
| An agent gets `401` from `/api/mcp`                                 | With a token: it has no **Agent access**, or it was revoked or expired. After signing in: the connection was disconnected or ended, so sign in again from the client. A `404` there means the MCP server is off. See the [agent troubleshooting table](/guide/agents#troubleshooting).                                   |
| `404` `Upload profile not found.` on every upload                   | The token is bound to a profile that an earlier version of Flare deleted. Open it in **Edit connection** and **Save** to give it settings of its own.                                                                                                                                                                    |
| `403` says an upload token expired or was revoked                   | The credential became invalid before upload finalization. Replace it and begin again.                                                                                                                                                                                                                                    |

Missing credentials, unknown tokens, expired tokens, revoked tokens, missing scopes, and required email verification intentionally share a generic `401` response. The server does not reveal which authentication check failed to an unauthenticated caller. An authenticated request lacking a current role permission returns `403`; restoring that role grant can restore access without issuing another token.

## Browser-session revocation and audit access

[Active sessions](/guide/account#login-history-and-active-sessions) tracks interactive sign-ins only. Revoking one browser session, or signing out every other one, does not revoke named API tokens or rotate the legacy upload credential. Signing out of every session, including the current one, also disconnects agents that signed in. Retire tokens separately in **Profile → Integrations** when responding to compromised access. Tokens are never accepted by the session-history or [audit API](./activity), even when their owner has Administrator or `audit.read`. Recorded token-authorized activity identifies the account and applicable operation without retaining the token secret.
