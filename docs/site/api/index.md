---
title: API & integrations
description: Connect your tools to Flare with scoped API tokens, uploads, short links, and signed webhooks.
---

# Build with Flare

Upload from a script, publish a build artifact, make a short link, or notify your own service when a file is ready. Flare's HTTP API uses your existing account, storage, and sharing settings. Named API tokens let each connection have its own permissions and lifetime.

You need a running Flare instance and an account. Every example uses `https://files.example.com` as a placeholder for **your instance**, not a shared Flare service.

## Your first upload

1. Open **Profile → Integrations** on your Flare instance.
2. Choose **New connection** and keep **API token**. **Upload files** is already ticked under **Allowed actions**. Give it a recognizable name, such as “Build artifacts,” and choose when the token expires.
3. Copy the secret when it appears. Flare cannot show it again.
4. Set `FLARE_URL` to your instance's HTTPS origin and provide `FLARE_TOKEN` through your shell environment or secret manager.
5. Send one file:

```sh
curl --fail-with-body \
  -H "Authorization: Bearer $FLARE_TOKEN" \
  -F 'file=@./screenshot.png' \
  "$FLARE_URL/api/files"
```

The response includes `data.pageUrl`, the share page to send to someone, alongside raw and download URLs. Let your HTTP client generate the multipart `Content-Type` boundary; do not set that header yourself.

<Screenshot src="/screenshots/handbook/integrations.webp" alt="Profile Integrations with the Connections card listing an API token and a screenshot tool with New connection, and the Webhooks card with New webhook and Delivery history" caption="Each account manages its own connections, webhook destinations, and delivery history in Profile → Integrations." />

## Explore a request

Use the builder to see how your choices change a request. It generates a command locally; run the command against your own instance when you are ready.

<ApiPlayground />

## Choose the right connection

| What you want to do                                                | Start here                                                                |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------- |
| Give a script only the permissions it needs                        | [Authentication and scopes](./authentication)                             |
| Upload, list, search, or filter files                              | [Files API](./files)                                                      |
| Upload a large file in parts                                       | [Chunked uploads](./files#chunked-uploads)                                |
| Browse shared archives or manage archives in your library          | [Archive API contracts](./archives)                                       |
| Create, list, or remove short links                                | [Short links API](./short-links)                                          |
| Run your own automation after an upload                            | [Webhooks](./webhooks)                                                    |
| Call Flare from a web app or PWA in the browser                    | [Call Flare from a web app](./authentication#call-flare-from-a-web-app)   |
| Let an AI agent work with files, archives, and account settings    | [Connect an agent](/guide/agents), then the [MCP server reference](./mcp) |
| Start with working code                                            | [Recipes](./recipes)                                                      |
| Integrate with browser sign-in, passkey requirements, and recovery | [Session security contracts](./security)                                  |
| Build browser session history or audit views                       | [Sessions and audit contracts](./activity)                                |
| Understand the rest of the application's routes                    | [Endpoint inventory](./endpoint-inventory)                                |

For ShareX, iTake, Flameshot, Spectacle, and Bash, choose the tool in **New connection** instead: Flare creates a named token for that tool alone and downloads its configuration with the token inside, so you can rotate or remove one tool without touching the others. An API token is for a custom connection: you choose its permissions and, for uploads, optional [upload settings](./authentication#upload-settings-on-a-token).

## Machine-readable references

- [Download the OpenAPI 3.1 document](/openapi.json) for all routes supported by named API tokens. Import it into an API client and replace the server URL with your instance.
- [Download the `file.ready` JSON Schema](/file-ready-event.schema.json) for validating webhook payloads.
- [Read the runnable Node.js example](https://github.com/FlintSH/Flare/blob/main/examples/integrations.mjs). It supports both uploading and receiving signed webhooks without extra packages.

The OpenAPI security scheme is HTTP Bearer authentication. Flare's permission names are application scopes; this is not an OAuth authorization flow.

The [MCP server](./mcp) is not in the OpenAPI document. It describes itself: `tools/list` returns the JSON Schema of every tool's arguments and answer for the connection that asks, and its [sign-in endpoints](./mcp#sign-in-with-oauth) are published in the two OAuth metadata documents under `/.well-known/`.

## Response conventions

The API has a few established response shapes. Check the HTTP status before reading the body, and use the reference for the endpoint you call.

| Operation                                                  | Successful response                                     |
| ---------------------------------------------------------- | ------------------------------------------------------- |
| Multipart upload, file types, create/list short links      | `{ "success": true, "data": ... }`                      |
| List files                                                 | `{ "success": true, "data": [...], "pagination": ... }` |
| Initialize upload, obtain part URL, upload part            | `{ "data": ... }`                                       |
| Complete with `PUT /api/files/chunks`                      | `{ "data": ... }`                                       |
| Complete with `POST /api/files/chunks/{uploadId}/complete` | Upload links directly, with no `data` wrapper           |
| Delete short link                                          | `204 No Content`, with no JSON body                     |

Errors contain an `error` string. Some include `success: false`; others do not. Authentication failures are `401` with `{ "error": "Unauthorized" }`, including an expired token or a missing scope. A body that isn't valid JSON returns `400` with `Invalid JSON.`, and a JSON body over 1 MiB returns `413` with `Request body is too large.`; endpoints that document a smaller limit apply it instead. Authenticated requests without the required role permission return `403`. Do not depend on a `success` field being present on every response.

JSON answers from 1 KiB to 1 MiB come gzipped when the request's `Accept-Encoding` accepts gzip, with `Content-Encoding: gzip` and the compressed `Content-Length`. HTTP libraries that send that header decode the answer for you; a request without it, such as plain `curl`, gets plain JSON. Flare 3.2.0 sent API answers uncompressed.

## Limits and compatibility

Uploads follow the same maximum file size, storage quotas, file checks, upload profiles, and expiration rules as the dashboard. There is no separate API storage pool. A named token owned by an administrator still has only its selected API scopes. Every token request also requires the owner's current role permission; role revocation applies on the next request.

The API paths currently have no version prefix. These references describe the implementation shipped with the documentation. Webhook payloads do carry an explicit `version: 1`; check that field when processing events. Use the documentation from your Flare release when maintaining an older instance.

The [sessions and audit routes](./activity) require an interactive browser session. The request builder deliberately offers no token-authenticated session-revocation or audit operation. Audit events do not add a webhook type; `file.ready` and its schema/signing/retry behavior are unchanged.

Over the REST API, named tokens currently cover file listing/uploads and short links. Account administration, token/webhook management, file deletion, changing an existing file's settings, and organization management are dashboard operations. The [endpoint inventory](./endpoint-inventory) identifies their authentication boundaries without implying that they are additional bearer-token APIs.

The [MCP server](./mcp) is a second way in, built for AI agents and off until an administrator enables it. An agent signs in through its owner's browser (OAuth 2.1) or sends a token with **Agent access**, and can then read file contents, organize, change sharing, delete, work with archives, and change its owner's account settings and upload profiles through MCP tools when it holds the matching [scopes](./authentication#scope-reference). The access token of a sign-in works on the MCP endpoint only, never on the routes above. An agent can also manage its owner's invites, and, where an administrator allows [administration through MCP](/admin/agents#administration-through-mcp), administer users, roles, content, and some instance settings. Those scopes do nothing over REST, and MCP has no tools for tokens or webhooks, or for changing how an account signs in.
