---
title: API
description: What an API token can do, what a 401, 403 or 404 means, and how to call Flare from a web app.
---

<script setup>
import { data as routes } from './routes.data.mjs'
</script>

# API

Create a token under **Profile → Integrations** with **New connection → API token** and send it as `Authorization: Bearer flr_YOUR_TOKEN`. If you don't see that, your role lacks **Manage API tokens**.

A new token expires after 90 days unless you choose another date. Choose it under **Connections** to extend it, even once it has expired, or to add scopes. The secret stays the same. Neither works with `admin:` scopes, which need a new token. If a token gets out, delete it there, because a new password doesn't stop it.

The commands on the API pages use these two variables:

```sh
export FLARE_URL=https://files.example.com
export FLARE_TOKEN=flr_YOUR_TOKEN
```

## Refused with 401, 403 or 404

A `403` is never about scopes, because a token that lacks one gets a `401`. Look at your role and at the token's **Upload settings** instead.

| Answer                                                                                   | What it means                                                                                                                                                                                                                                                                                                                                                          |
| ---------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `401` with `Unauthorized`                                                                | The token is wrong, expired or deleted, it lacks the scope [the route needs](#which-routes-take-a-token), or the route [takes no token](#what-a-token-can-t-do). Flare doesn't say which. A proxy that drops the `Authorization` header looks the same, and so does an email address you haven't verified if your Flare [requires it](../admin/email#who-must-verify). |
| `401` with `Authentication required` or `API credentials cannot authorize this request.` | The route never takes a token. Most of these only work in a browser where you're signed in.                                                                                                                                                                                                                                                                            |
| `403` starting with `You do not have permission` or `Your role`                          | Your role lacks a permission, which an administrator [can add](../admin/roles#permission-reference). In the [OpenAPI document](/openapi.json), `x-flare-permissions` names the ones a route needs.                                                                                                                                                                     |
| `403` starting with `This token`                                                         | The request asks for something the token's **Upload settings** [don't allow](#bind-uploads-to-a-profile). Leave it out.                                                                                                                                                                                                                                                |
| `403` with `Unauthorized`                                                                | The short link you want to change or delete is somebody else's.                                                                                                                                                                                                                                                                                                        |
| `404` or `401` without any text                                                          | You asked for a file, and [tokens don't open files](./files#open-a-file). A private one is `404`, your own too, and one with a password is `401`.                                                                                                                                                                                                                      |

## Scope reference

The first four scopes work over REST and for agents. The others only work for agents on the [MCP server](./mcp), so a token with `files:delete` gets a `401` from `DELETE /api/files/{id}`. You see them in the form after you tick **Agent access**, if [agents are switched on](../guide/agents#switch-it-on-for-your-instance). The `admin:` ones have [a switch of their own](../guide/agents#administration).

| Scope            | In the app                   | Allows                                                                           | Doesn't allow                                                                                 |
| ---------------- | ---------------------------- | -------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `files:upload`   | **Upload files**             | Upload files and pastes                                                          | List files, not even its own uploads                                                          |
| `files:read`     | **Read files**               | List and search your files, private ones and text in images included             | Open or download them                                                                         |
| `urls:read`      | **Read short links**         | List your short links                                                            | Create, change or delete them                                                                 |
| `urls:write`     | **Manage short links**       | Create, change and delete your short links                                       | List them                                                                                     |
| `files:content`  | **Read file contents**       | Read and download your files, private ones too                                   | Find them without `files:read`                                                                |
| `files:organize` | **Organize files**           | Move and tag files, create, change and delete folders and tags, cancel an expiry | Set an expiry without `files:delete`, or without `files:share` if it only makes files private |
| `files:share`    | **Change sharing**           | Change who can open your files, set passwords, share folders                     | Set an expiry                                                                                 |
| `files:delete`   | **Delete files**             | Delete files for good                                                            | Delete folders and tags                                                                       |
| `account:write`  | **Change account settings**  | Change your profile, avatar, theme, embeds, upload settings and upload profiles  | Change your email address or how you sign in                                                  |
| `invites:write`  | **Manage invites**           | List, create and revoke invites                                                  | Give invites roles without `admin:users`                                                      |
| `admin:read`     | **View administration**      | See users, roles, instance settings and the audit log                            | See saved secrets                                                                             |
| `admin:users`    | **Manage users and roles**   | Create, change and delete users and roles, sign users out                        | Set passwords or change email addresses                                                       |
| `admin:content`  | **Moderate content**         | Read, share and delete other people's files, list and delete their short links   | Change where those links lead                                                                 |
| `admin:settings` | **Change instance settings** | Change registration, storage, quotas, email policy and appearance                | Change sign-in settings, the mail server or custom code                                       |
| `mcp`            | **Agent access**             | Use the token on the MCP server                                                  | More than `get_account` without other scopes                                                  |

A scope never gives a token more than your role allows. Saving a paste also needs **Create pastes**, and changing where a short link leads needs both **Create links** and **Delete links**. Without **Share files**, Flare saves every upload as private and the answer doesn't tell you.

## What a token can't do

Over REST a token can upload, list your files and manage your short links. That's all, even if it belongs to an administrator. For these you have to be signed in to Flare in a browser:

- users, roles, instance settings, the audit log and everything else for administrators
- your password, email address, two-factor authentication, passkeys and sessions
- tokens, webhooks and screenshot tools
- folders, tags and upload profiles, and changing, sharing or deleting files

Over the [MCP server](./mcp), a token with **Agent access** can do more, as far as its [scopes](#scope-reference) go. It can change, share and delete files, use folders, tags and upload profiles, and with `admin:` scopes manage users, roles and settings. It can't change passwords, email addresses or how somebody signs in.

The old **Account upload token** under **Older setups** can do more, because it has no scopes. As far as your role allows, whoever has it can [download all your files and delete your account](../guide/screenshot-tools), so use an API token in your scripts.

## Which routes take a token

These are all of them, apart from `/api/mcp` for [agents](./mcp). What you send and get back is in the [OpenAPI document](/openapi.json). The addresses have no version in them, so take the document from [the handbook of the version you run](../versions).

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

A browser doesn't let an app on another site read Flare's answers. The app only sees an error like `Failed to fetch`, although the token is fine and the same request works with `curl`. Whoever runs the instance has to add the app's exact origin, such as `https://app.example.com` or `http://localhost:5173`, to [`FLARE_CORS_ORIGINS`](../hosting/configuration#optional) and run `docker compose up -d`, because a restart isn't enough.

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

Private files can't be read this way, not even with the token. Get public ones from `/api/files` and their `urlPath`, as in the example. On S3, `/api/files/{id}/download` sends the browser on to the bucket, which only answers a web app if its CORS rule allows `*`.

When you upload with `FormData`, don't set `Content-Type` yourself. Without the boundary that the browser adds to it, Flare answers `500` with `Upload could not be completed.`

::: warning Don't put your own token in the app
Every script on the page can read the token. Let each person paste their own, with only the scopes the app uses and an end date, and don't save it in the browser. Visitors without an account can't have one, so let the page send their files to a server of your own that keeps the token.
:::

## Bind uploads to a profile

Choose a profile under **Upload settings** when you create or edit a token, and its uploads always follow that profile. If it makes files private, nobody can publish anything with a leaked token that only has `files:upload`.

Flare refuses an upload with such a token that asks for another profile, or for a `visibility`, `expiration`, `expiryAction`, `shareStyle`, `tagIds` or `randomizeFileUrls` that differs from the profile. `expiresAt` is always refused, even as `null`. A `password` is allowed, and so is a folder if the profile doesn't name one. If you change a setting there without choosing a profile, all of them are fixed the same way.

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

The short link itself isn't in the answer. It's your address, `/u/` and the `shortCode`, here `https://files.example.com/u/launch`.

Without a `code` you get a random one. [One of your own](../guide/pastes#short-links) can have up to 64 letters, numbers, `-` and `_`, and you get a `409` if a link on your Flare has it, even with other capitals.
