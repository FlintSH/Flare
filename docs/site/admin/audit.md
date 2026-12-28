---
title: Audit log
description: Which event tells you who deleted, opened or changed something, what the log can't tell you, and how long it's kept.
---

# Audit log

**Admin → Audit log** shows what people, agents and Flare itself did on the whole server, newest first.

## Which event answers your question

**Sign-ins** and **Account changes** are buttons above the list. Category, action and outcome are under **Filters**, which only offers categories and actions that are already in the log.

| You want to know                      | Look for                                                                                                                                |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Who deleted a file                    | Its name, action **File delete**. **System** means the file expired.                                                                    |
| Who opened or downloaded it           | Its name, then **File view**, **File read** or **File download**. **File embed** is usually a chat app fetching the preview.            |
| When a short link was opened          | The code after `/u/` in its address. Everybody is **Anonymous** here, members too.                                                      |
| Where a member signed in from         | **Sign-ins** and their name. `ipAddress` is in **Details**.                                                                             |
| Whether someone is guessing passwords | **Sign-ins**, outcome **Failure**                                                                                                       |
| Who changed a setting                 | Category `settings`. `settingsKeys` in **Details** names it.                                                                            |
| Who changed someone's roles           | **Account changes**, action **User update** with `roles` under `changedFields` in **Details**. `before` and `after` have the `roleIds`. |
| Who joined with an invite             | Category `invites`, action **Invite redeem**. The list says **Anonymous**, but `accountName` in **Details** has the name.               |
| What an agent did                     | Category `mcp`                                                                                                                          |
| What Flare refused                    | Outcome **Denied**. **Failed activity** leaves these out.                                                                               |

The search field knows actions by their internal names, so `file.delete` finds deletions and "File delete" doesn't.

Failed sign-ins don't show up under **Person** or **View activity**, because Flare records them as **Anonymous**. To find attempts on one account, choose **Sign-ins** and search for the member's name. After 30 tries on one account or 100 from one address in 15 minutes, Flare refuses more and doesn't list them there, so an attack can be bigger than it looks.

## What it can't tell you

Visitors who aren't signed in are all **Anonymous**. You don't get their address either, because Flare records that only for sign-ins.

On S3, downloads, video and audio go through a [link that works for up to six hours](../hosting/storage#links-and-deleted-files). The log shows who got it, not whether they used it.

Previews, such as the pictures in a file list, aren't logged, and neither is a public video that a CDN plays without asking Flare.

For a changed setting you see which one, never the old or the new value, so you can't undo a change from the log. The same goes for email addresses and passwords.

An empty result isn't proof that nothing happened, because Flare answers requests even when it can't write to the log.

## What an address means

With a reverse proxy, `ipAddress` is what the proxy told Flare. If every sign-in has the same one, the proxy or CDN [doesn't pass on the real address](../hosting/reverse-proxy#behind-cloudflare-or-another-cdn). If Flare's port can be reached without the proxy, visitors can claim any address they like.

## Who can read it

Administrators can, and so can roles with **View audit log**. They see the names of all files, private and deleted ones too, and the addresses members signed in from. Reading the log in the browser isn't recorded.

When [administration through MCP](../guide/agents#switch-it-on-for-your-instance) is on, an agent with **View administration** can read the whole log through the MCP server too, if its owner may. So can an API token that also has **Agent access**.

## How long it's kept

The log grows forever, unless whoever runs the server sets [`FLARE_AUDIT_RETENTION_DAYS`](../hosting/configuration#optional). Flare then deletes events older than that many days for good.

Deleting an account leaves its name, filenames and sign-in addresses in the log, which matters when a member asks to be erased. You can't delete single entries. Flare deletes a member's login history after 90 days, but not the same sign-ins in this log.

## Get a copy

There's no export button. All events are in the database table `AuditEvent`, and this writes them to `audit.csv`:

```sh
docker compose exec -T db psql -U flare -d flare \
  -c 'COPY (SELECT * FROM "AuditEvent" ORDER BY "createdAt") TO STDOUT WITH (FORMAT csv, HEADER)' \
  > audit.csv
```

The file has private filenames and people's addresses in it. If your Compose file isn't the one from this handbook, [use its names](../hosting/maintenance).
