---
title: Account email
description: Let people reset their password by email, decide who has to verify an address, and get back in after a lockout.
---

# Account email

People can reset their password by email once SMTP is set up, **Email password recovery** is on and their address is verified.

## Set up SMTP

Fill in the form in **Settings → Email** (or use [environment variables](../hosting/configuration#email-environment-variables)). **Public Flare URL** has to start with `https://`, except on `localhost`. Use **Send test email**, and if the message arrives, turn on **Enable email**.

If a message never arrives but **Delivery status** says **Sent**, look for a bounce at your mail provider.

## Who must verify

You decide that with **Require email verification**:

| You choose                      | Who has to verify                                                       |
| ------------------------------- | ----------------------------------------------------------------------- |
| **Off** (default)               | Nobody                                                                  |
| **Optional**                    | Nobody, but people who sign up get a link                               |
| **Required for new users only** | New accounts, right away                                                |
| **Required for all users**      | New accounts right away, existing ones after 7 days or the time you set |

Anyone who hasn't verified by then only gets to the verification page, and their API tokens, screenshot tools and agents stop working. So before you choose **Required for all users**, turn email on and ask everyone to verify in **Profile**.

## Password recovery

Turn on **Email password recovery**. The sign-in page then has a **Forgot your password?** link, except while [**OIDC auto-login**](./sso#connect-a-provider) is on.

Reset links only go to accounts with a password and a verified address. New people get a link to verify theirs when they sign up, even if verification is **Off**. Ask everyone else to do it now, in **Profile**.

People see the same message whether a link was sent or not. If nothing comes, look for `Password reset email could not be queued` in the server log.

You can also set a password for them in **Users → Edit user**. If they've lost their authenticator or a required passkey, have them try [the other ways in](../guide/account#you-forgot-your-password-or-lost-your-codes) before you turn to [the database](./roles#get-back-in-through-the-database).

## Limits

There's a limit of 20 email requests an hour from one [IP address](../hosting/reverse-proxy#behind-cloudflare-or-another-cdn) and 5 for one recipient. Signing up with a verification link takes two, so from one office only about ten people an hour can join.

After 500 messages in a day (or the number you set), sign-ups with a verification link fail and nobody gets a reset link until midnight UTC.

Reset links work for 30 minutes, verification links for 24 hours.

## If nobody can sign in

One email setting that's missing or that Flare can't read is enough to lock everybody out. The right password gets you `Couldn't sign in. Try again.`, and people who are signed in see **Couldn't load this page**. Leave your recovery codes alone until it's fixed: each one you try is used up and doesn't let you in.

The server log says what's wrong:

```sh
docker compose logs | grep 'Unhandled server error'
```

If it's the value of a `FLARE_EMAIL_*` variable, correct it (Flare checks those even with email off).

`Unable to decrypt email data. Check the configured email encryption key.` means the [encryption key](../hosting/maintenance#encryption-keys) has changed. Put the old one back. If it's gone, or a setting that email needs is missing, turn email off to get in:

1. In `compose.yaml`, set `FLARE_EMAIL_ENABLED: 'false'` under `environment:` of the `flare` service ([like this](../hosting/configuration)) and run `docker compose up -d`.
2. Sign in at `/auth/login?local=1`. If the key that changed is `NEXTAUTH_SECRET`, your authenticator's codes no longer work. Use a recovery code or a passkey and [set the authenticator up again](../guide/account#you-lost-your-phone) right away.
3. In **Settings → Email**, enter the SMTP password again or fill in what's missing, and save. Then remove the variable, or set it back to `'true'` if you had it before, and run `docker compose up -d`.

If only the verification page is in your way, set `FLARE_EMAIL_VERIFICATION_MODE: 'off'` instead. When you turn email or verification back on, people who hadn't verified count as [existing accounts](#who-must-verify).
