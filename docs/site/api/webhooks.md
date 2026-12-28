---
title: Webhooks
description: The event Flare sends after each upload, its signature, retries and lost events.
---

# Webhooks

After each upload Flare can call your program, such as a chat bot. Enter its public HTTPS address under **Profile → Integrations** and save the signing secret, which you see only once.

For a receiver in your own network, use a tunnel, or have [`FLARE_WEBHOOK_ALLOW_PRIVATE_NETWORK`](../hosting/configuration#optional) set to `true` on the server, which also allows `http://`.

## The event

`file.ready` is the only event ([JSON Schema](/file-ready-event.schema.json)). It arrives a few seconds after each of your own uploads, private files and pastes included, but not after other people's, even for administrators. It doesn't wait for text recognition. Extracting an archive sends one per file, up to 1,000. Flare sends about 50 a minute for the whole server, so the last ones and everyone's newer events can take 20 minutes.

```json
{
  "version": 1,
  "id": "file.ready:cm_example",
  "type": "file.ready",
  "occurredAt": "2026-09-20T12:00:00.000Z",
  "data": {
    "id": "cm_example",
    "name": "screenshot.png",
    "mimeType": "image/png",
    "sizeBytes": 204800,
    "visibility": "PUBLIC",
    "passwordProtected": false
  }
}
```

**Send test** sends one with `"test": true` and the ID of a file that doesn't exist. Discord and Slack webhooks expect other fields, so your program has to sit in between.

To post a link, request [`/api/files?ids={data.id}`](./files#list-your-files) with a `files:read` token and put your Flare address before the `urlPath` you get. Check `visibility` and `passwordProtected` first, because the names of private and password-protected files are in there too. The token can't [download private files](./files#open-a-file).

## Verify the signature

`X-Flare-Signature` is `v1=` and the hex HMAC-SHA256 of `X-Flare-Timestamp`, a dot and the raw body. The key is the whole secret, `whsec_` included.

<<< @/../../examples/integrations.mjs#verify{js}

If the right secret still fails, a JSON parser got to the body first or your clock is over five minutes off.

[`integrations.mjs`](/integrations.mjs) is a complete receiver for Node.js 20 or later. Put your code in `onUpload`, start it and choose **Send test**:

```sh
FLARE_WEBHOOK_SECRET=whsec_YOUR-SECRET node integrations.mjs
```

It listens on port 8787 or `PORT`, on any path. Your reverse proxy has to add HTTPS.

## Answers, retries and lost events

| Your answer                                     | What Flare does                                             |
| ----------------------------------------------- | ----------------------------------------------------------- |
| `2xx` within 10 seconds, body up to 32 KiB      | Marks it as delivered                                       |
| `408`, `429`, `5xx`, too late, too long or none | Waits 1, 5, 30 and 120 minutes between tries, then gives up |
| Anything else, redirects included               | Gives up at once                                            |

Answer before you do anything slow. `integrations.mjs` only answers once `onUpload` is done, so have it put slow work in a queue. If your answer gets lost, the same event comes again, perhaps after newer ones, so skip an `id` you've already handled.

Some events never reach you:

- Pausing a webhook cancels what's waiting, and uploads during the pause aren't sent later.
- An event is cancelled if the file is deleted, or its visibility or password protection changes, before it's sent.
- With 1,000 events waiting for a webhook, or 5,000 for your account, Flare drops new ones. The history doesn't show them, so compare with [your file list](./files#list-your-files).

**Delivery history** shows the newest 50 with the status you answered, and **Retry** sends a failed one again. `Could not deliver webhook.` can also mean that your answer took over 10 seconds or was over 32 KiB. After a longer outage an administrator can use **Retry failed** at **Webhook deliveries** under **Settings → Maintenance**, which goes back seven days but skips what Flare gave up on at once.

## Replace the secret

**Replace secret** takes effect at once, for waiting events too. Update your receiver, then use **Retry** on what it refused in between, because Flare doesn't try a `401` again. Don't pause the webhook for this, or you lose what's waiting.
