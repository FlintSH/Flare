---
title: Users and roles
description: Let a friend moderate, see what each permission gives away, get somebody out again, and decide who can create an account.
---

# Users and roles

Every account has the role **Everyone**, plus any others you give it. No role can take away what another one allows.

## Let a moderator in

Flare has no role for moderators. Make one under **Admin → Roles** with **View users** and **View all content**, because it takes both to look through other people's files. Add **Edit all content** if moderators should make files private or change file passwords, and **Delete all content** if they should delete files and short links. Then give them the role in **Admin → Users**. That's also where they look through somebody's files, with **More actions → View content**.

Your private files are open to them too. What they open or download is in the [audit log](./audit#which-event-answers-your-question) under their name, but the previews they see in **View content** aren't. What they delete is gone, because Flare has no trash.

## Permissions that reach further than their name {#key-permissions}

At first only administrators have these, apart from **Edit profile**, which is in **Everyone**.

| Permission            | What somebody can do with it                                                                                                               |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| **View all content**  | Open and search everybody's files, private and password-protected ones too                                                                 |
| **Edit all content**  | Make a private file public or remove its password                                                                                          |
| **Edit users**        | Set a new password for an account that ranks below theirs, sign in to it and read its private files                                        |
| **Manage roles**      | Give everybody every permission they have themselves, by adding it to **Everyone**                                                         |
| **Email settings**    | Send Flare's mail through a server they run and read the password reset link of an administrator who has a password and a verified address |
| **Security settings** | Open registration, choose the single sign-on provider and switch on the MCP server                                                         |
| **Storage settings**  | Send all new uploads, private ones too, to a bucket they own                                                                               |
| **View audit log**    | See the names of private files and the IP addresses people sign in from                                                                    |
| **Edit profile**      | Delete their account with all its files                                                                                                    |

A new password or a reset link doesn't get anybody past an authenticator or a required passkey.

## Who can manage whom

An administrator can change every account and role, and that includes demoting or deleting you. For everybody else, the **Position** of a role in **Admin → Roles** counts, and a higher number ranks higher. They can only change roles and accounts below their own highest role, and only if they have every permission that the role or account has. Otherwise **Edit** is greyed out under **Users**. The three permissions for all content ignore this, so a moderator can open the files of people above them.

## Take access back

Flare can't suspend an account. You can take its roles away and set a new password, but only deleting it shuts somebody out completely.

| What you do                               | What ends                                                                            | What's left                                                                                                          |
| ----------------------------------------- | ------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| Take a role away                          | What only that role allowed, at the next request, in browsers, API tokens and agents | What **Everyone** allows, public links, short links, webhooks, planned expirations, accounts they created or invited |
| Set a new password or **Revoke sessions** | Browser sessions and agents that signed in                                           | Passkeys, single sign-on, API tokens, screenshot tools. After **Revoke sessions** also the old password              |
| Delete the account                        | Its files, links, folders, tags, invites, API tokens and webhooks                    | Accounts they created or invited, their entries in the audit log                                                     |

You can't see or delete somebody else's API tokens. Without **Manage API tokens** they can't either, but the tokens still work. To stop one, take away the permission it uses, such as **Upload files**, or delete the account. By default that permission comes from **Everyone**, so give everybody else a role with it before you take it out there.

Copies they've downloaded are out of your reach, and on S3 a download address they have works for [up to six hours](../hosting/storage#links-and-deleted-files).

If they use single sign-on, [block them at your provider](./sso#when-someone-leaves) before you delete the account. Otherwise the next sign-in makes a new one, unless **Auto-provision users** is off.

::: warning Deleting an account can't be undone
Have the person [export their files](../guide/account#take-your-files-with-you) first, because you can't do it for them. If they won't, copy the folder with their **URL ID** out of the storage. On a disk that's `docker compose cp flare:/app/uploads/URL-ID .`, and if the ID has ever changed, there's a folder for the old one too.
:::

## Keep a way in {#protect-a-recovery-account}

Have a second administrator who has tried their password at `/auth/login?local=1`. That page also works when Flare sends everybody straight to your provider. Flare refuses a change that would leave no administrator able to sign in. It can't know, though, whether you still have the password or passkey, or whether your provider works.

### Get back in through the database

If nobody can sign in, look for [a broken email setting](./email#if-nobody-can-sign-in) first. If one account has lost its password, or its phone and the recovery codes, this sets a new password and removes the authenticator and the passkey requirement. Run it in the folder with `compose.yaml`, with the account's address and a password of only letters and digits:

```sh
docker compose exec db psql -U flare -d flare \
  -c 'CREATE EXTENSION IF NOT EXISTS pgcrypto' \
  -c "UPDATE \"User\" SET password = crypt('NEW-PASSWORD', gen_salt('bf', 12)), \"totpSecret\" = NULL, \"passkeyRequired\" = false WHERE lower(email) = lower('you@example.com')"
```

If your Compose file isn't the one from this handbook, [use its names](../hosting/maintenance). `UPDATE 1` means it worked, `UPDATE 0` that no account has this address. Sign in at `/auth/login?local=1`, then change the password and set up two-factor again under **Profile → Security**.

## Accounts and sign-up

While **Allow registrations** is on in **Settings → Access**, anybody who finds your Flare can create an account. Closing registration stops neither invites nor [single sign-on](./sso#who-gets-an-account), which has a switch of its own, **Auto-provision users**.

Only administrators can create invites until you turn on **Let everyone create invites** or give a role **Create invites**. An invite is for one person and seven days unless you choose otherwise. People without **Create users** can have five at a time, each for one person and 30 days at most, until you change **Limits for members**.

Whoever joins gets what **Everyone** allows and the roles on the invite. When you take **Create invites** away from somebody, their links only pause, so revoke the ones you don't want under **Users → Invites**.

An invite is better than **New user**, where you know the person's password. Changing somebody's **URL ID** breaks every link they've shared that contains the old one.

You can't make two-factor compulsory. People turn it on themselves under **Profile → Security**.

## Permission reference

**Everyone** starts with the first 18, up to **Personal appearance**, and they only cover somebody's own files, links and account. To let only some people upload, move **Upload files** from **Everyone** to a role.

| Permission                                         | What the name doesn't say                                                                                                                             |
| -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| **View files** `files.read`                        | Download them                                                                                                                                         |
| **Upload files** `files.upload`                    | Screenshot tools and API tokens need it to upload                                                                                                     |
| **Edit files** `files.update`                      | Rename. Moving also needs **Manage folders**, tagging **Manage tags**, an expiry **Delete files** or **Share files**                                  |
| **Delete files** `files.delete`                    | For good                                                                                                                                              |
| **Share files** `files.share`                      | Access, passwords, link previews. New uploads are private without it, but public files don't change                                                   |
| **Create pastes** `pastes.create`                  | Needs **Upload files**                                                                                                                                |
| **Manage folders** `folders.manage`                | Upload into one                                                                                                                                       |
| **Share folders** `folders.share`                  | Needs **Manage folders**                                                                                                                              |
| **Manage tags** `tags.manage`                      | Set up automatic rules                                                                                                                                |
| **View links** `links.read`                        | Short links and their clicks                                                                                                                          |
| **Create links** `links.create`                    | With **Delete links** also change a target                                                                                                            |
| **Delete links** `links.delete`                    | For good                                                                                                                                              |
| **Edit profile** `profile.update`                  | Name, email, password, vanity URL                                                                                                                     |
| **Export account** `profile.export`                | Needs **View files** and **View links**                                                                                                               |
| **Manage upload profiles** `uploadProfiles.manage` | Change the default upload settings                                                                                                                    |
| **Manage API tokens** `tokens.manage`              | Connect agents and, with **Upload files**, screenshot tools                                                                                           |
| **Manage webhooks** `webhooks.manage`              | Tell [another program](../api/webhooks) about their uploads                                                                                           |
| **Personal appearance** `appearance.personal`      | Light or dark mode                                                                                                                                    |
| **Create invites** `invites.create`                | Adding roles needs **Assign roles**                                                                                                                   |
| **Manage all invites** `invites.manage`            | Whatever the creator's rank. Needs **View users**                                                                                                     |
| **View users** `users.read`                        | Opens **Users**, where you use everything down to **Delete all content**. Without it, **View all content** still opens private files at their address |
| **Create users** `users.create`                    | Lifts the limits on invites                                                                                                                           |
| **Edit users** `users.update`                      | Name, email, password, avatar, **URL ID**, vanity URL                                                                                                 |
| **Delete users** `users.delete`                    | With their files                                                                                                                                      |
| **Revoke sessions** `users.sessions`               | Not API tokens                                                                                                                                        |
| **Manage email access** `users.email`              | Exempt from verification, send the link again                                                                                                         |
| **Assign roles** `users.roles`                     | Only roles below yours                                                                                                                                |
| **View all content** `content.read`                | Files and short links                                                                                                                                 |
| **Edit all content** `content.update`              | Access and passwords                                                                                                                                  |
| **Delete all content** `content.delete`            | Files and short links                                                                                                                                 |
| **View audit log** `audit.read`                    | Everybody's activity                                                                                                                                  |
| **Manage roles** `roles.manage`                    | Only roles below yours                                                                                                                                |
| **View settings** `settings.read`                  | Opens **Settings**, which the next four and **Instance appearance** need                                                                              |
| **General settings** `settings.general`            | Text in images, visual search, credits                                                                                                                |
| **Security settings** `settings.security`          | Registration, invites, single sign-on, MCP server                                                                                                     |
| **Storage settings** `settings.storage`            | Bucket, upload limit, quotas                                                                                                                          |
| **Email settings** `settings.email`                | Mail server, verification, recovery                                                                                                                   |
| **Instance appearance** `appearance.manage`        | Custom CSS and head HTML need **Administrator**                                                                                                       |
| **Bypass storage quota** `quotas.bypass`           | The upload limit still counts                                                                                                                         |
| **Administrator** `administrator`                  | Everything, also administration by agents and what later versions add                                                                                 |
