---
title: MCP server
description: Where Flare's MCP server differs from the specification, how files get in and out, and what its limits are.
---

# MCP server

The MCP server's metadata, `tools/list` and error messages tell a client most of what it needs. If you use somebody else's client, follow [Connect an agent](../guide/agents) instead.

## Connect

Use the address exactly [as Flare shows it](../guide/agents#connect-your-agent), such as `https://files.example.com/api/mcp`. Flare refuses a sign-in whose `resource` is another address, for example the internal name a gateway uses. A `404` usually means an administrator hasn't [switched the MCP server on](../guide/agents#switch-it-on-for-your-instance).

The transport is Streamable HTTP without sessions. Your client signs in with OAuth or sends an [API token](../guide/agents#use-a-token) with **Agent access**. A token without it gets the same `401` as a wrong or expired one. The REST API refuses access tokens from a sign-in (`fla_...`) with `401`.

## Sign in

Clients register themselves (RFC 7591). Flare doesn't support client ID metadata documents, which the MCP specification now prefers, or OpenID Connect discovery. If your client finds no way to sign in, a proxy may be [answering `/.well-known/` itself](../hosting/reverse-proxy#what-the-proxy-must-leave-alone).

Save the `client_id`, because [registrations are limited](#limits). Flare deletes it after 24 hours if nobody has signed in with it. Register again when you get `invalid_client`.

When Flare refuses a sign-in request, for example because it has deleted the `client_id`, the person sees why and your `redirect_uri` is never called. It isn't called when they take too long either. Stop waiting after 20 minutes, because they have 10 to log in and another 10 to decide.

The person can allow less than you asked for. What you got is in `scope` in the token response.

Let only one worker refresh at a time. A used refresh token works again for 60 seconds, in case the answer got lost, but sending it later ends the whole connection. Leave `scope` out of a refresh. It limits the new tokens for good, even when the person allows more later.

Revoking any token ends the whole connection, with all its tokens and file URLs. Do that before the person signs in again. Otherwise the old connection still works, and an account can't have more than 50.

## What a call may do

When the connection or the person's [role](../admin/roles) doesn't allow a call, Flare answers `200` with `isError: true` and a text that usually starts with `Not allowed`. It never sends the `403` with `insufficient_scope` that the specification asks for. Too many calls get a `200` with `isError` too, not a `429`.

A tool that works on several files can fail for some of them without `isError`. Check `ok` for each file. `read_file` is the only tool without `structuredContent`. Its data is JSON in the first text block, and the file's contents come after it.

Text from files comes between `<untrusted-data-...>` tags. Pass them on unchanged, because they make your model less likely to follow instructions that somebody hid in a file. They can't rule it out.

## Tools

`tools/list` returns the tools this connection may call, each with a schema for its arguments. If one is missing, the person usually didn't allow it when they [connected the agent](../guide/agents#what-to-allow), or their role doesn't. Get the list again when you connect and after a `Not allowed`, because Flare never announces a change.

## Files in and out

With the URLs from these tools, files don't have to go through your model.

| Tool                                                                    | Request                                           | How long the URL works                    |
| ----------------------------------------------------------------------- | ------------------------------------------------- | ----------------------------------------- |
| `create_upload_url`                                                     | `POST` with the file as the multipart part `file` | 15 minutes to start one upload            |
| `read_file` with `download_url: true`, for a file or an archive `entry` | `GET`                                             | 10 minutes, as often as you like          |
| `export_account`                                                        | `GET`, which can't be resumed                     | 15 minutes to start, as often as you like |

::: warning Whoever has the URL has the file
These URLs work without a token or a password, and the one from `export_account` downloads every file in the account, private ones too. `read_file` returns one unasked when it can't show a file. Don't write these URLs to a log. If one gets out, delete the token or [disconnect the agent](../guide/agents#disconnect-an-agent), which ends its URLs at once.
:::

The file's settings are fixed when you create the upload URL. A token's own upload settings or its [profile](../api/#bind-uploads-to-a-profile) are the exception, because Flare reads them again at the upload.

Send the whole file in one request, up to the `max_file_bytes` in the tool's answer. If a proxy allows less, [upload in parts](./files#upload-a-large-file-in-parts) over the REST API with an API token.

Look for `"success":true` in the output of the returned `curl` command. It exits with 0 even when Flare refuses the file. A used URL answers `404` like an expired one. After a lost answer, check whether the file is there before you send it again.

To test your address and token without a client, ask for an upload URL. The token needs **Agent access** and **Upload files**.

```sh
export FLARE_URL=https://files.example.com
export FLARE_TOKEN=flr_YOUR_TOKEN
curl -sS "$FLARE_URL/api/mcp" \
  -H "Authorization: Bearer $FLARE_TOKEN" \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -H 'MCP-Protocol-Version: 2025-11-25' \
  --data '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"create_upload_url","arguments":{"filename":"dashboard.png","visibility":"private"}}}'
```

The answer is an event stream. The JSON on its `data:` line has the `upload_url` and a ready `curl` command.

To download one of your files instead, private ones too, send these `params`. The token then needs **Read file contents**. `file` takes an ID, a share link or a path such as `/abc123/report.pdf`. The URL is `download_url` in the JSON of the answer's first text block.

```json
{
  "name": "read_file",
  "arguments": { "file": "FILE_ID", "download_url": true }
}
```

## Limits

| What                                   | Limit                                                                                  |
| -------------------------------------- | -------------------------------------------------------------------------------------- |
| Tool calls                             | 120 a minute for each token or connection                                              |
| Uploads                                | 30 a minute for each token or connection, then `429` from an upload URL                |
| Unexpired file URLs                    | 20 downloads, 20 uploads and 20 exports for each token or connection                   |
| One request to `/api/mcp`              | 1 MiB                                                                                  |
| `extract_archive` and `create_archive` | Up to 2 minutes without sending anything, which your timeout has to allow              |
| Registrations                          | 10 an hour for each client address and redirect host, 100 for each address, then `429` |
| New tokens                             | 30 pairs an hour for each connection, then `429`                                       |
| Connection                             | Ends 90 days after its last refresh, or 30 days after sign-in with an `admin:*` scope  |

A hosted gateway should register once and use that `client_id` for everybody, because all its users come from one address. After a `429` on a refresh, wait for `Retry-After` and send the same refresh token again.

## Browser clients

A request with an `Origin` header gets a `403` unless that origin is Flare's own or listed in [`FLARE_CORS_ORIGINS`](../hosting/configuration#optional). A gateway has to leave out the browser's `Origin`. The sign-in endpoints a client calls answer every origin, which is why signing in can work from a web page and every call after it fails. File URLs send no CORS headers.
