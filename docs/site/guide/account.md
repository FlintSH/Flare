---
title: Your account
description: Get back in after losing your phone or passkeys, see what a change signs out, and export or delete your account.
---

# Your account

You'll find **Profile** in the avatar menu. The theme you choose there changes only your dashboard, not your share pages.

## You lost your phone

If you have a passkey on another device, sign in with that and turn the authenticator off as in step 2. You won't need a code.

Otherwise you need one of the ten recovery codes you saved when you set up two-factor. Don't sign out on a computer that's still signed in, because step 2 works there with your password and one of those codes.

1. Sign in with your email address and password, then choose **Use a recovery code**. **Use a passkey recovery code** is for [other codes](#you-lost-every-passkey) and doesn't take these.
2. You have five minutes to choose **Turn off** under **Profile → Security → Authenticator app** before Flare asks for another code.
3. That signs you out everywhere, and the old codes stop working. Sign in with your password, choose **Set up authenticator** for your new phone and save the ten new codes.

::: warning If that was your last code
Without a passkey, nothing turns two-factor off after those five minutes. Once you're signed out, only [whoever runs the server](#you-forgot-your-password-or-lost-your-codes) can let you back in.
:::

When your phone works but its codes don't, set its clock to automatic. A clock that's a minute off makes every code wrong.

## You lost every passkey

That locks you out only if you turned on **Require passkey to sign in**. Then choose **Use a passkey recovery code** on the sign-in page and enter one with your account's current email address. Within five minutes, add a new passkey, otherwise you'll need another code next time.

If you'd rather sign in without passkeys from now on, choose **Allow other sign-in methods** instead. These codes then stop working, so be sure that you know your password and, with two-factor on, still have your authenticator or its own codes.

If Flare sends you straight to SSO, open `/auth/login?local=1` for the normal sign-in page.

## You forgot your password or lost your codes

| You lost                                               | What gets you back in                                                                                                                                                    |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Your password                                          | **Forgot your password?** on the sign-in page, which only writes to a verified address. If it isn't there or no email comes, an administrator has to set a new password. |
| Your authenticator and all its codes                   | A passkey, otherwise only whoever runs the server.                                                                                                                       |
| Every passkey, when one is required, and all its codes | Only whoever runs the server.                                                                                                                                            |
| Your SSO provider                                      | A passkey, or a password an administrator sets for you, at `/auth/login?local=1`.                                                                                        |
| The inbox you have to verify                           | **Change email address** on the page that asks you to confirm it. If it isn't there, an administrator corrects your address or exempts you.                              |

Before you ask whoever runs the server, try a passkey on every device you've used. Then look for a browser that's still signed in and export your files there. It's signed out 30 days after you signed in, or at once when your password is reset.

No administrator can remove a lost authenticator or a passkey requirement in Flare, and a password reset doesn't either. It takes [a command on the server](../admin/roles#get-back-in-through-the-database), which leaves your files alone.

## A stolen device, or a sign-in you don't know

1. Change your password under **Profile → Security**. That signs out every browser and disconnects your agents. **Sign out everywhere else** would leave the agents connected.
2. Sign in again and remove the device's passkey there, and any you didn't add.
3. Under **Profile → Integrations**, delete or replace the screenshot tools and tokens that were on the device, because they go on working. That includes the [old upload token](./screenshot-tools) under **Older setups**.

If you only use SSO, secure your account at the provider first. Then choose **Sign out everywhere else** and disconnect your agents under **Profile → Integrations**.

## Before you turn on two-factor or require a passkey

Verify your email address first, otherwise a password reset can't reach you.

Once two-factor sign-in (2FA) is on, you can't sign in through SSO anymore. You need your password and a code, or a passkey.

**Require passkey to sign in** blocks your password, your authenticator and SSO until you lift it, and no administrator can do that for you. Add passkeys on two devices first, and guard the ten recovery codes you get like passwords, because one of them and your email address are enough to sign in. All your passkeys stop working when your Flare [moves to another hostname](../hosting/reverse-proxy#move-to-a-new-domain-or-hostname).

## What a change signs out or breaks

| Change                                                                                               | Browsers                         | Agents you signed in     | Upload tools, API tokens and agents with a token |
| ---------------------------------------------------------------------------------------------------- | -------------------------------- | ------------------------ | ------------------------------------------------ |
| New password, also by reset email, or new email address                                              | Signed out                       | Disconnected             | Still work                                       |
| Two-factor or the passkey requirement turned on or off, passkey added or removed, new recovery codes | Signed out                       | Disconnected             | Still work                                       |
| **Revoke sessions** by an administrator                                                              | Signed out                       | Disconnected             | Still work                                       |
| **Sign out everywhere else**                                                                         | Only the others signed out       | Still connected          | Still work                                       |
| Another role                                                                                         | Still signed in                  | Limited to the new role  | Limited to the new role                          |
| [Email verification](../admin/email#who-must-verify) required but missing                            | Only the verification page opens | Stopped until you verify | Stopped until you verify                         |

The link that confirms a new email address works for 24 hours. Changing or clearing your [vanity URL](./uploading#what-the-link-is-called) breaks the links that use the old one.

## Take your files with you

**Export all data** under **Profile → Your data** makes a ZIP of every file you have at that moment, in folders by upload date. The folder and tags each file has in Flare are in `user-data.json`, with the text read from images and your short links. File passwords, expiry dates, view counts, your avatar, upload profiles, tokens and webhooks aren't in the ZIP, and Flare can't import it.

Open it before you delete anything. An export is marked ready even if files were missing from storage, and the **Export** card says how many. Flare deletes the ZIP after three days, or after the time your administrator chose, between an hour and 30 days.

Even private and password-protected files are in the ZIP without protection, so don't pass it on. With S3 storage, its download link works for anyone for up to six hours.

## Delete your account

Two clicks delete your account without asking for your password, and Flare can't undo it. Don't stay signed in on a computer other people use. If you use SSO, sign out at your provider too, because signing out of Flare doesn't do that.

Your files, links, tokens, agents and invites go with it. A finished export goes too, so download that first. The audit log still has your name and your file names, and earlier backups still have your files.
