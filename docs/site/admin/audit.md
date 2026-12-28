---
title: Audit log
description: Find out who deleted, opened or changed something, what the log can't tell you, and how long it's kept.
---

# Audit log

When a file is gone or a setting isn't what it was, look under **Admin → Audit log**. It lists what people, agents and Flare itself did, newest first.

## What to look for {#which-event-answers-your-question}

Type a name into the search field, or start with a button above it, like **Sign-ins**, **Account changes** or **Failed activity**. Category, action and outcome are under **Filters**. If a category or action is missing there, it isn't in the log yet.

| You want to know                                | Look for                                                                                                                                              |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Who deleted a file                              | Its name, action **File delete**. If **System** did it, the file expired.                                                                             |
| Who opened or downloaded it                     | Its name, then **File view**, **File read** or **File download**. **File embed** is usually a chat app fetching the preview.                          |
| Whether a file was public or private before     | Its name, action **File update**. The old `visibility` is in **Details**, under `before`.                                                             |
| When a short link was opened                    | The code after `/u/` in its address. Everyone is **Anonymous** here, even members.                                                                    |
| Where a member signed in from                   | **Sign-ins** and their name. **Details** has the `ipAddress`.                                                                                         |
| Whether someone is guessing a member's password | **Sign-ins** and the member's name, outcome **Failure**                                                                                               |
| Who changed a setting                           | Category `settings`. The setting is in **Details**, under `settingsKeys`.                                                                             |
| Who changed someone's roles                     | **Account changes**, action **User update**. If `changedFields` in **Details** has `roles`, the old and new `roleIds` are under `before` and `after`. |
| Who joined with an invite                       | Category `invites`, action **Invite redeem**. The list says **Anonymous**, but **Details** has the name under `accountName`.                          |
| What an agent did                               | Category `mcp`                                                                                                                                        |
| What Flare refused                              | Outcome **Denied**. **Failed activity** leaves these out.                                                                                             |

You can also search for an action, but only by its internal name: `file.delete` finds deletions, "File delete" doesn't.

Failed sign-ins are all **Anonymous**, so you won't find them with the **Person** filter or **View activity** under **Users**.

## What it can't tell you

If somebody opened a file without signing in, the log only says **Anonymous**. There's no IP address either, because Flare only records those for sign-ins.

On S3, people download files through a [temporary link](../hosting/storage#links-and-deleted-files). The log says who got one, not whether they used it.

The pictures in a file list aren't logged. Neither are public videos from your CDN's cache, or who has looked at the log in the browser.

**Sign-ins** leaves out the guesses at a password that Flare turns away after 30 tries on one account or 100 from one IP address in 15 minutes.

You can see that a setting, an email address or a password changed, but not the old or new value.

If you find nothing, the entry may be missing: Flare goes on working when it can't write to the log.

## What the IP address means {#what-an-address-means}

Behind a reverse proxy, `ipAddress` is whatever the proxy says. If every sign-in has the same address, your proxy or CDN [doesn't pass on the real one](../hosting/reverse-proxy#behind-cloudflare-or-another-cdn). If people can reach Flare's port without the proxy, they can claim any address they like.

## Who can read it

Administrators can, and so can anyone whose role has **View audit log**. They see the names of all files, even private and deleted ones, and the IP addresses members signed in from.

If you've switched on [administration through MCP](../guide/agents#administration), an agent with **View administration** can read the whole log too, as long as its owner may.

## How long it's kept

Flare keeps everything, even the sign-ins that disappear from a member's login history after 90 days. To delete events after a year, set [`FLARE_AUDIT_RETENTION_DAYS`](../hosting/configuration#optional) to `365` on the server.

If a member asks you to erase their data, deleting the account isn't enough. Their name, filenames and the IP addresses they signed in from stay in the log and in older [backups](../hosting/maintenance#make-a-backup), and you can't delete single entries.

## Get a copy

There's no export button, but this writes the whole log to `audit.csv`:

```sh
docker compose exec -T db psql -U flare -d flare \
  -c 'COPY (SELECT * FROM "AuditEvent" ORDER BY "createdAt") TO STDOUT WITH (FORMAT csv, HEADER)' \
  > audit.csv
```

If your Compose file isn't the one from this handbook, [change the names in the first line](../hosting/maintenance).
