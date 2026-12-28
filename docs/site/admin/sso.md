---
title: Single sign-on
description: Connect Authentik, Keycloak, Google or another OIDC provider, decide who gets an account, and get back in when SSO fails.
---

# Single sign-on

Flare can sign people in through one OIDC provider, such as Authentik, Keycloak or Google. It makes a new account for each of them and never links one they already have, even with the same email address.

## Connect a provider

::: warning Check your way back in first
Sign in at `/auth/login?local=1` with an administrator's password before you change anything here, because Flare can't tell whether anybody still knows it.
:::

Create a confidential client at your provider, with the scopes `openid email profile` and this redirect URI, which starts with your [`NEXTAUTH_URL`](../hosting/configuration#required):

```text
https://files.example.com/api/auth/callback/oidc
```

Then enter its ID, its secret and the issuer URL in **Settings → Access**:

| Provider  | Issuer URL                                     |
| --------- | ---------------------------------------------- |
| Authentik | `https://auth.example.com/application/o/SLUG/` |
| Keycloak  | `https://auth.example.com/realms/REALM`        |
| Google    | `https://accounts.google.com`                  |

By default, Authentik 2025.10 and later reports every address as unverified, and Flare refuses everybody new. Turn off **Require verified email**, or give Authentik an `email` scope mapping that returns `email_verified` as `True`.

Test it in a private window with somebody who isn't in Flare yet, because SSO refuses the address of your administrator account. Turn on **OIDC auto-login** last. The sign-in page then sends everybody straight to your provider, and nobody can reset a password by email anymore.

## Who gets an account

Everyone your provider lets in gets one, even while **Allow registrations** is off. Flare can't filter by domain or group, so limit the app at the provider. With Google Workspace, set the app's audience to **Internal**, because a published **External** app lets in anyone with a Google account.

With **Auto-provision users** off, nobody new can use SSO, and you can't add them by hand. Existing accounts can't be moved to SSO either. Their owners get `An account with this email already exists.` and go on using their password, or start over under another address.

Groups at the provider don't become roles. New people can do what **Everyone** can until you give them a role in **Users**.

If you [require verification](./email#who-must-verify), people on SSO have to confirm their address by email too, even one your provider has verified. To spare them that from their next SSO sign-in, turn on **Accept verified addresses from SSO** under **Settings → Email → Advanced email settings**.

## Change the provider or its address

Flare recognizes people by the issuer URL and their ID at the provider. With a new domain, Authentik slug or Keycloak realm, SSO no longer gets anybody into their account.

Put the old issuer URL back to undo that. If you can't, set a password for each person in **Users → Edit user**. They still have their account and files, but Flare can't connect them to the new provider.

## When someone leaves

Blocking somebody at the provider only stops new SSO sign-ins. Browsers that are signed in work for up to 30 days, and passkeys, agents, API tokens, screenshot tools and a password you've set aren't affected.

Only deleting their account in **Users** ends all of it, and that deletes their files for good. [Take access back](./roles#take-access-back) has the smaller steps, because Flare can't suspend anybody. Block them at the provider first, or their next SSO sign-in makes a new account while **Auto-provision users** is on.

## If sign-in fails

When the provider is down, use a password or a passkey at `/auth/login?local=1`. If the right password fails there too, look at [If nobody can sign in](./email#if-nobody-can-sign-in).

`Sign-in with SSO failed. Please try again or contact an admin.` has its reason in the server log:

```sh
docker compose logs | grep 'SSO sign-in failed:'
```

`Missing OIDC verification cookies` can mean that somebody opened Flare at another address than your `NEXTAUTH_URL`.
