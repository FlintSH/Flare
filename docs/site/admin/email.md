---
title: Account email
description: Connect your mail server, decide who has to verify an address, find out why a password reset never arrived, and get back in when an email setting locks everyone out.
---

# Account email

Once you turn on **Enable email** in **Settings → Email**, Flare can send links to verify an address, confirm a new one or reset a password.

## Set up SMTP

Fill in the form there or set [environment variables](../hosting/configuration#email-environment-variables), which win over it. Links in emails need an `https://` address, except on `localhost`.

**Send test email** tries it out, and **Delivery status** below lists the last messages. There, **Sent** only means that your mail server took a message, so look for bounces at your mail provider.

## Who must verify

Nobody has to by default. When you require it, people who haven't verified only get to the verification page, and their API tokens, screenshot tools and agents are refused.

With **Required for all users**, that happens to everyone who hasn't verified after 7 days, or the time you set. So turn email on and ask everyone to verify in **Profile** before you choose it.

**Optional** only sends a link to people who sign up, and **Off** does that too while **Email password recovery** is on.

## Password recovery

A reset link only goes to a verified address, and only if the account has a password. Exempting somebody from verification doesn't change that. The form gives the same answer whether it sends a link or not, and the server log only helps if it has `Password reset email could not be queued`, with the reason.

You can set somebody's password in **Users → Edit user**, but a lost authenticator or a passkey requirement can only be removed [in the database](./roles#get-back-in-through-the-database). [Your account](../guide/account#you-forgot-your-password-or-lost-your-codes) has what they can try first.

## Limits

Flare takes 20 email requests an hour from one [client address](../hosting/reverse-proxy#behind-cloudflare-or-another-cdn) and 5 for one recipient. Signing up counts when it sends a link, and confirming that link counts again, so a group behind one address stops at about ten people an hour.

After 500 messages in a day, or the number you set, those sign-ups fail and Flare sends no resets until midnight UTC.

Reset links work for 30 minutes, verification links for 24 hours. Turning email off drops whatever hasn't been sent, and people have to ask for it again.

## If nobody can sign in

One email setting that Flare can't use locks everybody out. The right password gets `Couldn't sign in. Try again.`, and signed-in people see **Couldn't load this page**. Don't try recovery codes until it's fixed, because each try uses one up without letting you in. The server log has the reason:

```sh
docker compose logs | grep 'Unhandled server error'
```

If it's the value of a `FLARE_EMAIL_*` variable, correct that one, because Flare checks them all even with email off.

`Unable to decrypt email data. Check the configured email encryption key.` means the [encryption key](../hosting/maintenance#encryption-keys) has changed. Put the old one back. If it's gone, or a setting that email needs is missing, turn email off to get in:

1. In `compose.yaml`, add `FLARE_EMAIL_ENABLED: 'false'` under `environment:` of the `flare` service, [like this](../hosting/configuration), and run `docker compose up -d`.
2. Sign in at `/auth/login?local=1`. If `NEXTAUTH_SECRET` is what changed, authenticator codes no longer work. Use a recovery code or a passkey and [set your authenticator up again](../guide/account#you-lost-your-phone) right away.
3. In **Settings → Email**, save the SMTP password again or fill in what's missing. Then remove the variable, or set it back to `'true'` if you had turned email on with it, and run `docker compose up -d`.

If only the verification page is in your way, set `FLARE_EMAIL_VERIFICATION_MODE: 'off'` instead, because email still goes out then.

Either way, the rule starts over when you turn it back on. With **Required for new users only**, people who hadn't verified never have to, and with **Required for all users** they get a new grace period.
