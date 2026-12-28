---
title: Users and roles
description: Let a friend moderate, see what each permission gives away, shut somebody out, and decide who can create an account.
---

# Users and roles

Every account has the role **Everyone**, plus any others you give it. Permissions add up: if one role allows something, another can't take it away.

## Let a moderator in

There's no ready-made role for moderators, but you can make one under **Admin → Roles**. To look through other people's files, it needs both **View users** and **View all content**. If your moderators should also make files private or change file passwords, add **Edit all content**. **Delete all content** lets them delete files and short links. There's no trash, so whatever they delete is gone. For invites and account passwords, add **Create invites** and **Edit users**.

Give them the role in **Admin → Users**. That's also where they'll look through somebody's files, with **More actions → View content**.

A moderator can open your private files. You'll see what they opened or downloaded in the [audit log](./audit#which-event-answers-your-question), but not the previews they looked at in **View content**.

## Permissions that allow more than the name says {#key-permissions}

At first only administrators have these, apart from **Edit profile**, which is in **Everyone**.

| Permission            | What somebody can do with it                                                                                                                                    |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Email settings**    | Send Flare's mail through their own server, read password reset links and get into any account with a password and a verified address, even an administrator's  |
| **Edit users**        | Set a new password for an account that ranks below theirs, sign in and read its private files. Changing its **URL ID** breaks every link that uses the old one. |
| **Manage roles**      | Give every permission they have to all your users, by adding it to **Everyone**                                                                                 |
| **Security settings** | Let strangers create accounts, by opening registration or choosing their own single sign-on provider, and let [AI agents](../guide/agents) connect              |
| **Storage settings**  | Send all new uploads, even private ones, to a bucket they own                                                                                                   |
| **View all content**  | Open and search everybody's private and password-protected files                                                                                                |
| **Edit all content**  | Make a private file public or remove its password                                                                                                               |
| **View audit log**    | See the names of private files and the IP addresses people sign in from                                                                                         |
| **Edit profile**      | Delete their own account with all its files                                                                                                                     |

A new password or a reset link doesn't get anyone past an authenticator or a required passkey, but you can't make two-factor compulsory.

## Who can manage whom

An administrator can change every account and role, and could even demote or delete you.

Without **Administrator**, your friend can only change accounts and roles that rank below their own highest role, and none with a permission they don't have themselves. The rank is the role's **Position** in **Admin → Roles** (higher numbers rank higher).

Rank doesn't matter for files: **View**, **Edit** and **Delete all content** work on everybody's, including yours.

## Take access back

You can't suspend an account. Only deleting it shuts somebody out completely:

| What you do                               | What ends                                                                               | What's left                                                                                                                                                                                                           |
| ----------------------------------------- | --------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Take a role away                          | Everything only that role allowed. It stops right away, even for API tokens and agents. | What **Everyone** allows. Their public links, short links, webhooks and expiry dates go on working, and accounts they created or invited stay.                                                                        |
| Set a new password or **Revoke sessions** | Browser sessions and agents that signed in                                              | Passkeys, single sign-on, API tokens and screenshot tools. If [password recovery](./email#password-recovery) is on, they can change the new password by email. After **Revoke sessions**, their password still works. |
| Delete the account                        | Its files, links, folders, tags, invites, API tokens and webhooks                       | Accounts they created or invited, and their entries in the audit log                                                                                                                                                  |

You can't see or delete somebody else's API tokens. To make them useless without deleting the account, take away all its permissions, even those from **Everyone**:

1. Give your other users a role with what they need.
2. Clear every permission in **Everyone**. From then on, new accounts can't do anything until you give them the role from step 1.
3. Take every other role away from the account.

If the account gets them back, the tokens work again. It doesn't help to take away only **Manage API tokens**: the tokens go on working, and their owner can't delete them anymore.

With S3 storage, any download link they have works for [up to six hours](../hosting/storage#links-and-deleted-files).

If they use single sign-on, [block them at your provider](./sso#when-someone-leaves) before you delete the account. With **Auto-provision users** on, their next sign-in would make a new one.

::: warning Deleting an account can't be undone
Ask them to [export their files](../guide/account#take-your-files-with-you) first. You can't do that for them, but you can copy their folder out of the storage. It's named after the **URL ID** you see in **Admin → Users**. On a disk, `docker compose cp flare:/app/uploads/URL-ID .` copies it. If the ID has ever changed, there's a folder for the old one too.
:::

## Keep a way in {#protect-a-recovery-account}

You should have a second administrator, in case you lose your password or passkey. If you use single sign-on, have them try their password at `/auth/login?local=1`, which still works when your provider is down.

### Get back in through the database

If nobody can sign in, look for [a broken email setting](./email#if-nobody-can-sign-in) first.

The command below is for when you can't get in yourself, or when somebody has lost their phone and the recovery codes. It sets a new password and removes the authenticator and the passkey requirement. For somebody else's forgotten password, **Users → Edit user** is enough.

Run it in the folder with `compose.yaml`, with the account's email address and a new password of only letters and digits. If your Compose file isn't from this handbook, put in [its names](../hosting/maintenance) for the service `db`, the database user `flare` and the database `flare`.

```sh
docker compose exec db psql -U flare -d flare \
  -c 'CREATE EXTENSION IF NOT EXISTS pgcrypto' \
  -c "UPDATE \"User\" SET password = crypt('NEW-PASSWORD', gen_salt('bf', 12)), \"totpSecret\" = NULL, \"passkeyRequired\" = false WHERE lower(email) = lower('you@example.com')"
```

`UPDATE 1` means it worked. `UPDATE 0` means no account has that email address. Sign in at `/auth/login?local=1`, then change the password and set up two-factor again under **Profile → Security**.

## Accounts and sign-up

While **Allow registrations** is on in **Settings → Access**, anybody who finds your Flare can create an account. When it's off, people can still join with an invite, or through [single sign-on](./sso#who-gets-an-account) if **Auto-provision users** is on.

With **New user**, you choose somebody's password and know it. An invite is better. By default the link works for one person and seven days. Anyone who has it can sign up and gets the roles you've added, so send it privately.

Only administrators can create invites until you turn on **Let everyone create invites** or give a role **Create invites**. People can then have five at a time, each for one person and up to 30 days, unless you change the **Limits for members**.

Taking **Create invites** away from somebody only pauses their invites. Revoke the ones you don't want under **Users → Invites**.

## Permission reference

**Everyone** starts with the first 18, up to **Personal appearance**. They only cover people's own files, links and account.

| Permission                                         | What the name doesn't say                                                                                                  |
| -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| **View files** `files.read`                        | Includes downloads                                                                                                         |
| **Upload files** `files.upload`                    |                                                                                                                            |
| **Edit files** `files.update`                      | Moving a file also needs **Manage folders**, tagging it **Manage tags**, and an expiry **Delete files** or **Share files** |
| **Delete files** `files.delete`                    |                                                                                                                            |
| **Share files** `files.share`                      | Access, passwords and link previews. Without it, new uploads are private, but public files stay public.                    |
| **Create pastes** `pastes.create`                  | Needs **Upload files**                                                                                                     |
| **Manage folders** `folders.manage`                | Uploading into a folder also needs **Upload files**                                                                        |
| **Share folders** `folders.share`                  | Needs **Manage folders**                                                                                                   |
| **Manage tags** `tags.manage`                      | Includes automatic rules                                                                                                   |
| **View links** `links.read`                        | Short links and their clicks                                                                                               |
| **Create links** `links.create`                    | Changing a target also needs **Delete links**                                                                              |
| **Delete links** `links.delete`                    |                                                                                                                            |
| **Edit profile** `profile.update`                  | Name, email, password, avatar, vanity URL                                                                                  |
| **Export account** `profile.export`                | Needs **View files** and **View links**                                                                                    |
| **Manage upload profiles** `uploadProfiles.manage` | Includes the default upload settings                                                                                       |
| **Manage API tokens** `tokens.manage`              | Connect agents and, with **Upload files**, screenshot tools                                                                |
| **Manage webhooks** `webhooks.manage`              | Tell [another program](../api/webhooks) about their uploads                                                                |
| **Personal appearance** `appearance.personal`      | Light or dark mode                                                                                                         |
| **Create invites** `invites.create`                | Adding roles to an invite needs **Assign roles**                                                                           |
| **Manage all invites** `invites.manage`            | Needs **View users**                                                                                                       |
| **View users** `users.read`                        | Opens **Users**, where they use everything down to **Delete all content**                                                  |
| **Create users** `users.create`                    | Lifts the limits on invites                                                                                                |
| **Edit users** `users.update`                      | Name, email, password, avatar, **URL ID**, vanity URL                                                                      |
| **Delete users** `users.delete`                    | With their files                                                                                                           |
| **Revoke sessions** `users.sessions`               |                                                                                                                            |
| **Manage email access** `users.email`              | Exempt somebody from verification, send the link again                                                                     |
| **Assign roles** `users.roles`                     | Only roles below their own                                                                                                 |
| **View all content** `content.read`                | Includes short links. Without **View users**, they need a file's link to open it.                                          |
| **Edit all content** `content.update`              |                                                                                                                            |
| **Delete all content** `content.delete`            |                                                                                                                            |
| **View audit log** `audit.read`                    |                                                                                                                            |
| **Manage roles** `roles.manage`                    |                                                                                                                            |
| **View settings** `settings.read`                  | Opens **Settings**, which the next four and **Instance appearance** need                                                   |
| **General settings** `settings.general`            | Text in images, visual search, credits                                                                                     |
| **Security settings** `settings.security`          | Registration, invites, single sign-on, MCP server                                                                          |
| **Storage settings** `settings.storage`            | Bucket, upload limit, quotas                                                                                               |
| **Email settings** `settings.email`                | Mail server, verification, password recovery                                                                               |
| **Instance appearance** `appearance.manage`        | Custom CSS and head HTML need **Administrator**                                                                            |
| **Bypass storage quota** `quotas.bypass`           | The upload limit still counts                                                                                              |
| **Administrator** `administrator`                  | Everything, including administration by agents and what later versions add                                                 |
