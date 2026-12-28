---
title: API
description: What an API token can do, what a 401, 403 or 404 means, and how to call Flare from a web app.
---

<script setup>
import { data as routes } from './routes.data.mjs'
</script>

# API

To call Flare from a script, you need an API token. Create one under **Profile → Integrations** with **New connection → API token**, and send it with every request as `Authorization: Bearer flr_YOUR_TOKEN`. For uploads, **Upload files** is the only scope it needs. If you can't find **New connection**, your role doesn't have **Manage API tokens**.

The commands on the API pages use these two variables:

```sh
export FLARE_URL=https://files.example.com
export FLARE_TOKEN=flr_YOUR_TOKEN
```

Now you can [upload a file](./files#upload-a-file). Without **Share files** in your role, uploads still go through, but they're all private and the response doesn't tell you.

A token lasts 90 days unless you choose something else. After that, your script gets a `401` until you extend the token under **Connections**. You can also add scopes there. A token with an `admin:` scope can't be extended, and you can't add an `admin:` scope to an existing token. Create a new token in those cases.

Never commit a token. If one gets out, delete it under **Connections** (a new password won't stop it). That doesn't undo what somebody did with it, so [check your files, short links and invites](../guide/agents#disconnect-an-agent) too.

## Refused with 401, 403 or 404

| Answer                                                                                   | What it means                                                                                                                                                                                                                                                                                                                             |
| ---------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `401` with `Unauthorized`                                                                | The token is wrong, expired or deleted, or it lacks the scope [the route needs](#which-routes-take-a-token). If the token is fine, maybe the route [takes no token](#what-a-token-can-t-do), a proxy drops the `Authorization` header, or your Flare [requires a verified email address](../admin/email#who-must-verify) and yours isn't. |
| `401` with `Authentication required` or `API credentials cannot authorize this request.` | Tokens don't work here. Most of these routes need a browser where you're signed in.                                                                                                                                                                                                                                                       |
| `403` starting with `You do not have permission` or `Your role`                          | Your role is missing a permission, which an administrator [can add](../admin/roles#permission-reference). The [OpenAPI document](/openapi.json) lists what a route needs under `x-flare-permissions`.                                                                                                                                     |
| `403` starting with `This token`                                                         | You've asked for something the token's **Upload settings** [don't allow](#bind-uploads-to-a-profile). Leave it out of the request.                                                                                                                                                                                                        |
| `403` with `Unauthorized`                                                                | The short link you want to change or delete belongs to someone else.                                                                                                                                                                                                                                                                      |
| `404` or `401` without any text                                                          | You've asked for a file, and [tokens don't open files](./files#open-a-file). You get a `404` for a private file, even if it's yours, and a `401` for one with a password.                                                                                                                                                                 |

## Scope reference

The first four scopes are for scripts and agents, the others only for agents on the [MCP server](./mcp). Even with `files:delete`, a script can't delete a file.

You'll see the agents' scopes in the form once you tick **Agent access**. If you can't find it, [agents are switched off](../guide/agents#switch-it-on-for-your-instance). The `admin:` scopes have [a second switch](../guide/agents#administration).

| Scope            | In the app                   | Allows                                                                           | Doesn't allow                                                                                |
| ---------------- | ---------------------------- | -------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `files:upload`   | **Upload files**             | Upload files and pastes                                                          | List files, not even its own uploads                                                         |
| `files:read`     | **Read files**               | List and search your files, including private ones and the text in images        | Open private files or ones with a password                                                   |
| `urls:read`      | **Read short links**         | List your short links                                                            | Create, change or delete them                                                                |
| `urls:write`     | **Manage short links**       | Create, change and delete your short links                                       | List them                                                                                    |
| `files:content`  | **Read file contents**       | Read and download your files, including private ones                             | Find them. That takes `files:read`                                                           |
| `files:organize` | **Organize files**           | Move and tag files, create, change and delete folders and tags, cancel an expiry | Set an expiry. That also takes `files:delete`, or `files:share` if it makes the file private |
| `files:share`    | **Change sharing**           | Change who can open your files, set passwords, share folders                     | Set an expiry                                                                                |
| `files:delete`   | **Delete files**             | Delete files for good                                                            | Delete folders and tags                                                                      |
| `account:write`  | **Change account settings**  | Change your profile, avatar, theme, embeds, upload settings and upload profiles  | Change your email address or how you sign in. A new avatar also takes `files:content`        |
| `invites:write`  | **Manage invites**           | List, create and revoke invites                                                  | Add roles to an invite. That also takes `admin:users`                                        |
| `admin:read`     | **View administration**      | See users, roles, instance settings and the audit log                            | See saved secrets                                                                            |
| `admin:users`    | **Manage users and roles**   | Create, change and delete users and roles, sign users out                        | Set passwords or change email addresses                                                      |
| `admin:content`  | **Moderate content**         | Read, share and delete other people's files, list and delete their short links   | Change where those links lead                                                                |
| `admin:settings` | **Change instance settings** | Change registration, storage, quotas, email policy and appearance                | Change sign-in settings, the mail server or custom code                                      |
| `mcp`            | **Agent access**             | Use the token on the MCP server                                                  | Anything else. Without another scope, an agent can only call `get_account`                   |

A scope only helps if your role allows the same thing. For a paste, your role also needs **Create pastes**, and to change where a short link leads, it needs both **Create links** and **Delete links**.

## What a token can't do

A script can upload, list your files and manage your short links. That's all, even with an administrator's token. An agent on the [MCP server](./mcp) can do more with the right [scopes](#scope-reference), but [not everything](../guide/agents#what-no-agent-can-do). For the rest, you have to be signed in to Flare in a browser.

Don't use the old **Account upload token** (under **Older setups**) in your scripts. It has no scopes, and anyone who finds it can [download all your files and delete your account](../guide/screenshot-tools) if your role allows that.

## Which routes take a token

This is the whole list, apart from `/api/mcp` for [agents](./mcp). What you send and get back is in the [OpenAPI document](/openapi.json). If your Flare is older than this handbook, take the document from [the handbook of your version](../versions).

<table tabindex="0">
  <thead>
    <tr>
      <th>Route</th>
      <th>Scope</th>
      <th>What it does</th>
    </tr>
  </thead>
  <tbody>
    <tr v-for="{ method, path, scope, summary } in routes" :key="method + path">
      <td style="min-width: 200px"><code style="white-space: normal">{{ method }} <template v-for="part in path.split('/').slice(1)"><wbr />/{{ part }}</template></code></td>
      <td><code style="white-space: nowrap">{{ scope }}</code></td>
      <td>{{ summary }}</td>
    </tr>
  </tbody>
</table>

## Call Flare from a web app

If your app runs on another site, the browser doesn't let it read Flare's responses. All you see is an error like `Failed to fetch`, even though the same request works with `curl`.

The person who runs your Flare has to add the app's exact origin, such as `https://app.example.com` or `http://localhost:5173`, to [`FLARE_CORS_ORIGINS`](../hosting/configuration#optional) and run `docker compose up -d`.

```js
const flare = 'https://files.example.com'
const token = 'flr_YOUR_TOKEN' // from the person using the app, never hardcoded

const response = await fetch(`${flare}/api/files?visibility=public`, {
  headers: { Authorization: `Bearer ${token}` },
})
if (!response.ok) throw new Error((await response.json()).error)
const { data } = await response.json()

// Files need no token. Skip the ones with a password.
const file = data.find((item) => !item.hasPassword)
const bytes = await fetch(`${flare}/api/files${file.urlPath}`)
```

Open files the way the example does, not with `/api/files/{id}/download`. On S3, the download sends the browser on to the bucket, which only answers a web app if its CORS rule allows `*`.

When you upload with `FormData`, don't set `Content-Type` yourself. The browser adds a boundary to it, and without that you get a `500` with `Upload could not be completed.`

::: warning Don't put your own token in the app
Every script on the page can read it. Ask people for a token of their own, with an end date and only the scopes the app uses, and don't save it in the browser.

Visitors without an account can't have one. Let the page send their files to a server of your own, and keep your token there.
:::

## Bind uploads to a profile

To make a script always upload with the same settings, choose an [upload profile](../guide/uploading#upload-settings-and-profiles) under **Upload settings** when you create or edit its token. If that profile makes files private and `files:upload` is the only scope, nobody can publish anything with a leaked token.

With a profile, the script can't choose much itself:

| Your script sends                                                                                                                                        | What happens                                                                |
| -------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| Another profile, any `expiresAt` (even `null`), or a different `visibility`, `expiration`, `expiryAction`, `shareStyle`, `tagIds` or `randomizeFileUrls` | You get an error                                                            |
| A `password`                                                                                                                                             | It works                                                                    |
| A folder                                                                                                                                                 | It works if the profile doesn't name one. Somebody else's folder is a `404` |

The table also applies if you change any of the **Upload settings** without choosing a profile. Choose only **Private**, for example, and the script has to stick to the `expiration` in your Default.

## Shorten a link

With a token that has `urls:write`:

```sh
curl --fail-with-body \
  -H "Authorization: Bearer $FLARE_TOKEN" \
  -H 'Content-Type: application/json' \
  --data '{"url":"https://example.com/a/long/path","code":"launch"}' \
  "$FLARE_URL/api/urls"
```

```json
{
  "success": true,
  "data": {
    "id": "cm_link",
    "shortCode": "launch",
    "targetUrl": "https://example.com/a/long/path",
    "clicks": 0,
    "createdAt": "2026-09-20T12:00:00.000Z",
    "userId": "cm_account"
  }
}
```

The response doesn't contain the short link itself. It's your Flare's address plus `/u/` and the `shortCode`, here `https://files.example.com/u/launch`.

Leave out `code` and you get a random one. A `409` means [the code you chose](../guide/pastes#short-links) is taken. With a `launch` on your Flare, you can't have `Launch` either.
