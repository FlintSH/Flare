---
title: MCP server
description: Where Flare's MCP server differs from the specification, how files get in and out, and what its limits are.
---

# MCP server

If you aren't writing an MCP client yourself, follow [Connect an agent](../guide/agents) instead.

## Connect

The MCP server speaks Streamable HTTP, without sessions. Use the address exactly [as Flare shows it](../guide/agents#connect-your-agent), for example `https://files.example.com/api/mcp`. The sign-in fails if your client sends any other address as its `resource`, such as a gateway's internal name. If you get a `404`, the server is probably [still switched off](../guide/agents#switch-it-on-for-your-instance).

Clients can sign in with OAuth or send an [API token](../guide/agents#use-a-token) that has **Agent access**. If the token doesn't have it, you'll see the same `401` as for a wrong or expired one. The access tokens you get from the sign-in (they start with `fla_`) only work on the MCP server.

You can test your address and token without a client, with [the `curl` command further down](#files-in-and-out).

## Sign in

If your client can't find a way to sign in, [check whether a proxy answers `/.well-known/` itself](../hosting/reverse-proxy#what-the-proxy-must-leave-alone). If it isn't the proxy, your client may rely on client ID metadata documents (which the MCP specification now prefers) or OpenID Connect discovery. Flare has neither: clients register themselves (RFC 7591).

There's [a limit on registrations](#limits) for each IP address, so save the `client_id` you get. If you run a hosted gateway, use it for all your users. Flare deletes it if nobody signs in within 24 hours, and then you have to register again.

If the user isn't back at your `redirect_uri` after 20 minutes, you can stop waiting. They have 10 to log in and another 10 to decide. If Flare refuses the sign-in, for example because it has deleted the `client_id`, it only tells the user.

After a refresh, the old refresh token works for another 60 seconds, in case the response got lost. Sending it later ends the whole connection, so let one worker refresh and pass the new tokens on to the others. Don't send `scope` when you refresh. It limits the new tokens for good, even if the user allows more later.

When a user signs in again, the old connection keeps working and counts towards the 50 an account can have. Revoke any of its tokens first. That ends the whole connection, including its file URLs.

## When a call isn't allowed {#what-a-call-may-do}

If the connection or the user's [role](../admin/roles) doesn't allow a call, you still get a `200`, not the `403` with `insufficient_scope` from the specification. The result has `isError: true` and a text that usually starts with `Not allowed`.

## Tools

`tools/list` only has the tools that the user [allowed](../guide/agents#what-to-allow) and their role permits. Flare won't tell you when the list changes. Get it again when you connect and after a `Not allowed`.

If a tool works on several files, `isError` isn't set when only some of them fail. Check `ok` for each file.

The data is in `structuredContent`, except with `read_file`. There it's JSON in the first text block, followed by the contents of the file.

Text from a file comes between `<untrusted-data-...>` tags. Pass it to your model with the tags unchanged. They help, but the model can still fall for instructions hidden in the file.

## Files in and out

These tools give you a URL, so files don't have to go through your model:

| Tool                                                                    | Request                                                                                       | How long the URL works                    |
| ----------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- | ----------------------------------------- |
| `create_upload_url`                                                     | `POST` with the file as the multipart part `file`, or [in parts](#send-a-large-file-in-parts) | 15 minutes to start one upload            |
| `read_file` with `download_url: true`, for a file or an archive `entry` | `GET`                                                                                         | 10 minutes, as often as you like          |
| `export_account`                                                        | `GET`, which can't be resumed                                                                 | 15 minutes to start, as often as you like |

::: warning Anyone with the URL can get the file
The URLs work without a token or a password, and the one from `export_account` downloads every file in the account, even private ones. Keep them out of your logs, and watch out for `read_file`: if it can't show a file, it returns a URL without being asked. If a URL gets out, [disconnect the agent or delete its token](../guide/agents#disconnect-an-agent).
:::

Set the file's name, visibility and other options when you create the upload URL. The upload can't change them.

The response has two commands for the agent's shell. `curl` sends the whole file in one request, which is fine up to 64 MiB. `parts_command` sends anything larger in parts, so it also gets through a proxy with a limit per request, like Cloudflare's 100 MB. Either way, the file can't be over `max_file_bytes`.

You can also ask for an upload URL with `curl`. The token needs **Agent access** and **Upload files**.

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

The response is an event stream, and the JSON on its `data:` line has the `upload_url` and a `curl` command. If you copy the command from there, take out the backslashes and put in the path to your file. It exits with 0 even if Flare refuses the file, so look for `"success":true` in its output.

If you don't get a response to an upload, check whether the file is there before you try again. The URL answers `404` whether it's used or expired.

### Send a large file in parts

`parts_command` needs a POSIX shell with `curl`, and room for one part in the temp folder. If a request fails with a `5xx`, it tries again. If the command is stopped, run it again within 24 hours of the last part and it continues where it was. The file must not change in between.

To write your own client, send these requests to the `upload_url`:

1. `POST` a form with the file's `filename` and its `size` in bytes. The response has `data.part_bytes`, currently 64 MiB, and `data.next_part`, the first part that's missing. You can send the same form again later to see where to continue.
2. `PUT` each part to the URL with `?part=1`, `?part=2` and so on, as the raw body. All of them have `part_bytes` bytes, except the last one.
3. `POST` a form with `finish=1`. You get the file's links in `data`. If there's no answer, which happens when a proxy won't wait for a large file to be put together, send it again. For five minutes after the file is saved, you get the same links.

```sh
curl -sS "$UPLOAD_URL" --data-urlencode "filename=backup.zip" -d "size=$(($(wc -c < backup.zip)))"
split -b 64m backup.zip part.
curl -sS "$UPLOAD_URL?part=1" -T part.aa
curl -sS "$UPLOAD_URL?part=2" -T part.ab
curl -sS "$UPLOAD_URL" -d finish=1
```

A file can have up to 10,000 parts, or 625 GiB. An `expires_in` counts from the end of the upload.

## Get files out

To download one of your files, even a private one, send these `params` instead. `file` can be an ID, a share link or a path like `/abc123/report.pdf`. The token needs **Agent access** and **Read file contents**.

```json
{
  "name": "read_file",
  "arguments": { "file": "FILE_ID", "download_url": true }
}
```

## Limits

| What                                   | Limit                                                                                                    |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Tool calls                             | 120 a minute for each token or connection, then a `200` with `isError`                                   |
| Uploads                                | 30 a minute for each token or connection, then `429` from an upload URL                                  |
| Unexpired file URLs                    | 20 downloads, 20 exports and 20 unfinished uploads for each token or connection                          |
| One request to `/api/mcp`              | 1 MiB                                                                                                    |
| `extract_archive` and `create_archive` | Up to 2 minutes before you hear anything                                                                 |
| Registrations                          | From one IP address: 10 an hour for the same redirect host, 100 an hour altogether, then `429`           |
| New tokens                             | 30 pairs an hour for each connection, then `429`. Send the same refresh token again after `Retry-After`. |
| Connection                             | Ends 90 days after its last refresh, or 30 days after sign-in with an `admin:*` scope                    |

## Browser clients

If signing in works in your web page but every call after it fails, check [`FLARE_CORS_ORIGINS`](../hosting/configuration#optional). `/api/mcp` sends a `403` for any `Origin` header that isn't Flare's own or listed there. A gateway shouldn't pass on the browser's `Origin`.

File URLs never send CORS headers, so your page can't read their responses even if its origin is listed.
