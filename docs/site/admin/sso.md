---
title: Single sign-on
description: Connect Authentik, Keycloak, Google or another OIDC provider, decide who gets an account, and get back in when SSO fails.
---

# Single sign-on

You can connect one OIDC provider, like Authentik, Keycloak or Google, and people can sign in with the account they have there.

## Connect a provider

::: warning Check your way back in first
Sign in at `/auth/login?local=1` with an administrator's password before you change anything here.
:::

Create a confidential OAuth client at your provider (Google calls it a **Web application**) with the scopes `openid email profile`. The redirect URI starts with your [`NEXTAUTH_URL`](../hosting/configuration#required):

```text
https://files.example.com/api/auth/callback/oidc
```

Then turn on **Enable OIDC sign-in** in **Settings → Access** and enter the client's ID, its secret and the issuer URL:

| Provider  | Issuer URL                                     |
| --------- | ---------------------------------------------- |
| Authentik | `https://auth.example.com/application/o/SLUG/` |
| Keycloak  | `https://auth.example.com/realms/REALM`        |
| Google    | `https://accounts.google.com`                  |

Use an `https://` issuer URL. Flare checks that the provider's discovery document (`/.well-known/openid-configuration`) advertises the same `issuer` (allowing a trailing slash) and `https://` endpoints. Plain `http://` is only allowed for loopback addresses in development.

By default, Authentik 2025.10 and later reports every address as unverified, and new people can't get in. Turn off **Require verified email** in Flare, or give Authentik an `email` scope mapping that returns `email_verified` as `True`.

Test it in a private window, with an email address that isn't in Flare yet (so not your administrator's). Turn on **OIDC auto-login** last. The sign-in page then sends everybody straight to your provider, and password resets by email stop working.

## Who gets an account

Everyone your provider lets in gets one, even while **Allow registrations** is off. If that's too many, limit the app at your provider: Flare has no filter for domains or groups.

At Google, an **External** app lets in anyone with a Google account, even in **Testing**. With Google Workspace, set the app's audience to **Internal**. Otherwise, turn **Auto-provision users** off once everyone has signed in. Then nobody new can use SSO, even if you make an account for them.

Anyone whose address already has a Flare account gets `An account with this email already exists.` Flare can't link the two, so they go on using their password. With another address, they'd get a second, empty account.

New people start with the **Everyone** role, whatever groups they're in at your provider. You can give them more in **Users**.

If you [require verification](./email#who-must-verify), people on SSO have to confirm their address by email too. To spare them that, turn on **Accept verified addresses from SSO** under **Settings → Email → Advanced email settings**. It counts from their next SSO sign-in. With Authentik, it also needs the scope mapping above.

## Change the provider or its address

If you change providers, or yours gets a new domain, Authentik slug or Keycloak realm, nobody gets into their account with SSO anymore.

Put the old issuer URL back and it works again. If you can't, set a password for each person in **Users → Edit user**. They keep their account and files, and sign in with that password from then on.

## When someone leaves

Block them at your provider first. That only stops new SSO sign-ins. A browser that's signed in works for up to 30 days, and passkeys, agents, API tokens, screenshot tools and a password you've set for them aren't affected.

Only deleting their account in **Users** ends all of that, and it deletes their files for good. To keep the files, follow [Take access back](./roles#take-access-back) instead.

## If sign-in fails

When your provider is down, sign in with a password or a passkey at `/auth/login?local=1`. If the right password doesn't work there either, see [If nobody can sign in](./email#if-nobody-can-sign-in).

If you get `Sign-in with SSO failed. Please try again or contact an admin.`, the reason is in the server log:

```sh
docker compose logs | grep 'SSO sign-in failed:'
```

`Missing OIDC verification cookies` can mean that somebody opened Flare at another address than your `NEXTAUTH_URL`.

`OIDC discovery issuer ... does not match configured issuer ...` means the `issuer` field in your provider's `/.well-known/openid-configuration` differs from the **Issuer URL** in Flare. Enter the exact issuer URL your provider advertises.
