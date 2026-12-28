---
title: Your account
description: Get back in after losing your phone or passkeys, see what signs you out, and export or delete your account.
---

# Your account

You'll find **Profile** in the avatar menu.

## You lost your phone

If a computer is still signed in, don't sign out there. Start at step 2, and Flare will ask for your password and a recovery code.

1. Sign in with a passkey on another device. If you don't have one, enter your email address and password, choose **Use a recovery code** and enter one of the ten you saved when you set up two-factor.
2. Go to **Profile → Security → Authenticator app** and choose **Turn off**. Do that within five minutes of signing in, or Flare asks for your password and another code.
3. This signs you out everywhere, and the old codes stop working. Sign in with your password, choose **Set up authenticator** for your new phone and save the ten new codes.

::: warning If that was your last code
If you don't have a passkey either, turn two-factor off within those five minutes. After that Flare wants another code, and once you're signed out, only [the person who runs the server](#you-forgot-your-password-or-lost-your-codes) can let you back in.
:::

If the phone was stolen, hurry: a thief who gets into Flare on it can delete your account without your password. Once you're in, [there's more to do](#a-stolen-device-or-a-sign-in-you-don-t-know).

When your phone works but its codes don't, set its clock to automatic. A clock that's a minute off makes every code wrong.

## You lost every passkey

You're only locked out if you turned on **Require passkey to sign in**. In that case, choose **Use a passkey recovery code** on the sign-in page and enter your email address and one of the ten codes you got when you turned it on. You have five minutes to add a new passkey under **Profile → Security** before Flare wants another code.

If you'd rather sign in without passkeys, choose **Allow other sign-in methods** there instead. The passkey recovery codes stop working then, so check first that you know your password. With two-factor on, you'll also need your authenticator or a two-factor recovery code.

If Flare sends you straight to SSO, open `/auth/login?local=1` for the normal sign-in page.

## You forgot your password or lost your codes

| You lost                                                                                 | What gets you back in                                                                                                              |
| ---------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Your password                                                                            | **Forgot your password?** on the sign-in page. If you don't see it, or no email comes, an administrator has to set a new password. |
| Your authenticator and all its recovery codes                                            | A passkey, or the person who runs the server.                                                                                      |
| Every passkey and passkey recovery code, if you turned on **Require passkey to sign in** | Only the person who runs the server.                                                                                               |
| Your SSO provider                                                                        | A passkey, or a password that an administrator sets for you. Both work at `/auth/login?local=1`.                                   |
| Access to the email address you have to verify                                           | **Change email address** on the verification page, or an administrator, who can also exempt you.                                   |

Before you ask for help, try a passkey on every device you've used. If a browser is still signed in, export your files there soon. It's signed out 30 days after you signed in, or right away if your password is reset.

An administrator can't remove a lost authenticator or a passkey requirement in Flare, not even by resetting your password. It takes [a command on the server](../admin/roles#get-back-in-through-the-database), which leaves your files alone. If you're the only administrator and can't get in, the same command sets you a new password.

## A stolen device, or a sign-in you don't know

1. Change your password under **Profile → Security**, or [reset it](#you-forgot-your-password-or-lost-your-codes) if you don't know it. That signs out every browser and disconnects the [AI agents](./agents) you signed in. If you don't have a password in Flare, choose **Sign out everywhere else** there and disconnect your agents under **Profile → Integrations**.
2. Secure your email account, and your account at the SSO provider if you use one. Whoever is in there can get back into Flare with **Forgot your password?** or through SSO.
3. Sign in again and choose **Sign out everywhere else**, in case somebody got back in that way. If the button isn't there, no other browser is signed in.
4. On the same page, remove the device's passkey and any you didn't add. If signing in requires a passkey, also choose **Replace passkey recovery codes**.
5. Your new password doesn't stop screenshot tools, tokens or webhooks. Under **Profile → Integrations**, delete everything you didn't add, and delete or replace what was on the stolen device.
6. Choose **Replace token** under **Older setups** too. Every account has that [old upload token](./screenshot-tools), and anyone who was signed in could copy it.
7. Go through your upload settings, invites, short links, public files and shared folders. What somebody changed there stays that way. If you're an administrator, they could also have made accounts, set other people's passwords or changed settings. Look yourself up in the [audit log](../admin/audit).

## Before you turn on two-factor or require a passkey

Verify your email address first. Password resets only go to a verified one.

With two-factor sign-in (2FA) on, you can't use SSO anymore.

**Require passkey to sign in** blocks your password, your authenticator and SSO, and no administrator can turn it off for you. Add passkeys on two devices first. If your Flare [moves to another hostname](../hosting/reverse-proxy#move-to-a-new-domain-or-hostname), all your passkeys stop working and you'll need one of the ten passkey recovery codes.

Flare shows recovery codes only once, so save them somewhere other than your phone. If you lose them, choose **Replace recovery codes** or **Replace passkey recovery codes** under **Profile → Security** while you can still sign in. A passkey recovery code and your email address are all anyone needs to sign in as you.

## What signs you out {#what-a-change-signs-out-or-breaks}

| Change                                                                                               | Browsers                   | Agents you signed in | Upload tools, API tokens and agents with a token                                        |
| ---------------------------------------------------------------------------------------------------- | -------------------------- | -------------------- | --------------------------------------------------------------------------------------- |
| New password (also by reset email), new email address, **Revoke sessions** by an administrator       | Signed out                 | Disconnected         | Still work, but a reset by email can replace the [old upload token](./screenshot-tools) |
| Two-factor or the passkey requirement turned on or off, passkey added or removed, new recovery codes | Signed out                 | Disconnected         | Still work                                                                              |
| **Sign out everywhere else**                                                                         | Only the others signed out | Still connected      | Still work                                                                              |

You have 24 hours to click the link that confirms a new email address.

## Take your files with you

**Export all data** under **Profile → Your data** packs all your files into a ZIP, in folders by upload date. The `user-data.json` in it has their folders and tags in Flare, the text read from images and your short links. File passwords, expiry dates and upload profiles aren't included, and Flare can't import the ZIP.

Look inside before you delete anything. The ZIP doesn't have what you've uploaded since you started the export, and the **Export** card tells you if files were missing from storage. You have three days to download it, unless your administrator changed that.

Don't pass the ZIP on. Your private and password-protected files are in there without any protection. On S3 storage, the download link works for anyone who has it, for up to six hours.

## Delete your account

Download your export first. It's deleted with your account, files, links and invites, and you can't undo that. Your name and file names stay in the audit log, and your files in older backups.

It only takes two clicks and no password, so don't stay signed in on a computer other people use. If you use SSO, sign out at your provider too.
