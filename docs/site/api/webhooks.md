---
title: Webhooks
description: What Flare sends your program after each upload, and why an event might not arrive.
---

# Webhooks

Flare can call a program of yours, like a chat bot, each time you upload something. Enter the program's public HTTPS address under **Profile → Integrations** and save the signing secret.

For an address in your own network, like `http://192.168.1.20:8787`, you need a tunnel or [`FLARE_WEBHOOK_ALLOW_PRIVATE_NETWORK`](../hosting/configuration#optional) set to `true` on the Flare server.

## The event

There's only one event, `file.ready` ([JSON Schema](/file-ready-event.schema.json)). Flare sends it as a `POST` request a few seconds after the upload:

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

An event from **Send test** has `"test": true` next to `type`, and its file doesn't exist.

You only get events for your own uploads, even if you're an administrator. That includes pastes, private files and every file in an archive you extract. Flare sends about 50 a minute, so a large archive can delay everyone's events by 20 minutes.

Discord and Slack webhooks expect other fields. Your program has to sit in between and check `visibility` and `passwordProtected`, or the names of private and password-protected files end up in the chat.

To post a link, request [`/api/files?ids={data.id}`](./files#list-your-files) with a `files:read` token and put your Flare address in front of the `urlPath`. You can [download public files](./files#open-a-file) by their ID, but not private ones.

## Verify the signature

[`integrations.mjs`](/integrations.mjs) is a complete receiver for Node.js 20 or later. Put your code in `onUpload`, start it and choose **Send test**:

```sh
FLARE_WEBHOOK_SECRET=whsec_YOUR-SECRET node integrations.mjs
```

It listens on port 8787 and needs your reverse proxy for HTTPS. Flare only waits 10 seconds for `onUpload`, so put slow work in a queue.

To check the signature yourself, sign `X-Flare-Timestamp`, a dot and the raw body with HMAC-SHA256 and the whole secret (`whsec_` included). `X-Flare-Signature` has to be `v1=` and the result in hex.

<<< @/../../examples/integrations.mjs#verify{js}

If it fails with the right secret, a JSON parser got to the body first or your clock is over five minutes off.

## Responses, retries and lost events {#answers-retries-and-lost-events}

| Your response                                  | What Flare does                                             |
| ---------------------------------------------- | ----------------------------------------------------------- |
| `2xx` within 10 seconds, body up to 32 KiB     | Marks it as delivered                                       |
| `408`, `429`, `5xx`, too late, too big or none | Waits 1, 5, 30 and 120 minutes between tries, then gives up |
| Anything else, redirects included              | Gives up right away                                         |

Events can arrive out of order. If your response gets lost, the event comes again. Skip an `id` you've already handled.

If an event doesn't arrive, look at **Delivery history** first. It has the newest 50 deliveries from all your webhooks, and **Retry** for those that failed. `Could not deliver webhook.` can mean that the response was too slow or too big.

After a longer outage, an administrator can use **Retry failed** next to **Webhook deliveries** in **Settings → Maintenance**. It goes back seven days, but leaves out what Flare gave up on right away, like a `401`.

Some events never reach you:

- Pausing a webhook cancels everything that's waiting, and uploads during the pause aren't sent later.
- Once 1,000 events are waiting for a webhook, or 5,000 for your account, new ones are dropped. The history doesn't show them. If your program saves every `data.id`, compare those with [your file list](./files#list-your-files).
- Deleting a file, changing its visibility, or adding or removing its password cancels an event that's still waiting.

## Replace the secret

**Replace secret** takes effect right away, for waiting events too. Update your receiver soon, then use **Retry** on what got a `401` (it only goes back 50 deliveries). Don't pause the webhook for this, or you lose what's waiting.
