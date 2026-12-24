---
description: Connect an OpenID Connect provider, understand provisioning and email proof, and keep a working local recovery path.
---

# Single sign-on with OIDC

Flare supports one configured OpenID Connect provider. Users can sign in through your existing identity service while Flare retains its own accounts, file ownership, and roles. Configure it under **Settings → Access → Single sign-on (OIDC)** with `settings.security`.

The 2.1 dependency refresh preserves existing provider settings and issuer/subject bindings; it does not enable email-only account linking. After [upgrading](/hosting/maintenance#upgrading-from-an-older-version), test both a linked SSO account and your local administrator fallback.

## Connect a provider

The administrator recovery safeguard checks that an SSO-only administrator’s saved issuer matches the configured, enabled provider. A trailing slash on the issuer URL doesn't affect the match. Disabling or changing the only working administrator provider is refused; create and test a local-password administrator before making that change.

1. Keep a working local administrator account and test `/auth/login?local=1` before changing the normal sign-in flow.
2. Create a confidential OIDC application in your identity provider.
3. Register this exact redirect URI, replacing the hostname:

   ```text
   https://files.example.com/api/auth/callback/oidc
   ```

4. Ensure the provider permits the `openid email profile` scopes and returns a stable subject plus an email claim, in the ID token or from its userinfo endpoint.
5. Enter the issuer URL, client ID, and client secret in Flare. The issuer must serve discovery at `ISSUER/.well-known/openid-configuration`.
6. Enable OIDC, set the sign-in button label, and save.
7. Test sign-in in a separate browser/private window using a new eligible provider identity before enabling auto-login.

Flare uses provider discovery, ID tokens, PKCE, and state checks. The callback origin should match `NEXTAUTH_URL` and your public HTTPS hostname. Do not enter a discovery-document URL as the issuer: Flare appends the discovery path itself.

### What Flare checks

The sign-in button starts SSO with a `POST` that carries the page's CSRF token. Opening `/api/auth/signin/oidc` in a browser shows the sign-in page instead of going to the provider. Flare then refuses a sign-in, before any account is created or found, when:

- The provider's response names another issuer in its `iss` parameter. A provider whose discovery document advertises `authorization_response_iss_parameter_supported` must send `iss` on every response. Both checks happen before Flare redeems the code.
- The ID token's signature doesn't verify with a key from the provider's `jwks_uri`, or its `iss` or `aud` doesn't match the issuer and client ID.
- The ID token has no `iss`, `sub`, `aud`, `exp` or `iat`, or it expired more than 10 seconds ago by the server clock.
- Its `azp` names another client, or it names several audiences without an `azp`.
- It carries a `nonce`. Flare sends none, so a token with one was issued for another request.
- Its `at_hash` doesn't match the access token issued with it.

Flare 3.2.0 and earlier made the same checks through next-auth, but accepted only RS256 signatures; Flare now accepts any algorithm the provider's published key supports, such as ES256. Some rolling builds from December 2026 checked only the signature, issuer, audience and expiry, allowed 15 seconds of clock difference, and started SSO from a plain link.

When a provider replaces a signing key, even under the same key ID, Flare fetches the key set again as soon as a token doesn't verify with its saved copy, at most once every 30 seconds. Some rolling builds kept refusing sign-ins for up to 10 minutes after such a change.

When the provider refuses, the code exchange fails or one of these checks fails, Flare writes `SSO sign-in failed:` and the reason to the server log at the `error` level, for example `SSO sign-in failed: OIDC ID token azp claim names another client`. The person only sees a generic message. The line can quote the provider's own error text, but Flare never writes tokens or the client secret to it.

Flare's account rules don't write that line. When the provider shared no email, an account with that email already exists, automatic sign-up is off, a new account's email isn't verified, or the account requires a passkey or local two-factor authentication, the login page tells the person which one. The [audit log](/admin/audit) records a failed `auth.login` with the method `oidc`, under **Sign-ins**.

<Screenshot src="/screenshots/preferences/settings-access.png" alt="Access settings with registration and OIDC provider controls" caption="Password registration and OIDC provisioning are separate access decisions." />

## Provider settings

| Setting                   | Default            | Behavior                                                                                  |
| ------------------------- | ------------------ | ----------------------------------------------------------------------------------------- |
| Enable OIDC sign-in       | Off                | Makes the provider available when issuer, client ID, and client secret are also present   |
| Issuer URL                | Empty              | Identity provider's issuer; trailing slash is normalized for subject identity             |
| Client ID / Client secret | Empty              | Credentials for the provider application                                                  |
| Sign-in button text       | `Sign in with SSO` | Label shown to users                                                                      |
| Auto-provision users      | On                 | Allows a new eligible provider identity to create a Flare account inheriting Everyone     |
| Require verified email    | On                 | Requires `email_verified=true` for a new identity before account creation                 |
| OIDC auto-login           | Off                | Redirects the usual login page to OIDC; `/auth/login?local=1` still exposes local sign-in |

These settings are stored in the database. There are no `FLARE_OIDC_*` server environment overrides in the current implementation.

The client secret never shows again once saved. Leaving the field empty keeps it, as long as the issuer URL stays the same. When you change the issuer, enter the client secret again in the same save; otherwise Flare answers **Enter the client secret again when changing the OIDC issuer** and saves nothing, so a saved secret is never sent to a provider it was not saved for. A trailing slash on the issuer doesn't count as a change. Earlier versions kept the saved secret for a new issuer.

With auto-login on, every sign-out opens `/auth/login?local=1`, so Flare doesn't send the person straight back to the provider. That includes **Sign out** in the account menu, the phone navigation sheet, Profile, and the email verification page, and the sign-out after someone deletes their own account. Signing out of Flare doesn't end the provider's own session; choosing the sign-in button can still continue without a password prompt. Earlier builds sent the Profile button, the verification page's **Sign out**, and account deletion to the auto-login page. An active provider session could then sign the person straight back in or, after deletion, create a new, empty account when **Auto-provision users** is on.

A session that ends without a sign-out, for example one an administrator revokes, sends that browser to the usual login page on its next visit, where auto-login can sign it in again while the provider session lasts.

## Account creation and identity

Flare identifies an OIDC account by **issuer and subject**, not by its email alone. A provider that sends the subject as a number, such as `12345`, links the account as that number's text, as Flare 3.2.0 and earlier did; some rolling builds from December 2026 refused such sign-ins. New provisioned accounts inherit **Everyone**, just like local registrations. Assign additional roles through **Users** when needed. Provider groups or role claims are not mapped to Flare roles; changing identity-provider membership does not edit Flare role assignments. Existing OIDC accounts keep their assigned Flare roles on sign-in.

| Situation                                                             | Result                                      |
| --------------------------------------------------------------------- | ------------------------------------------- |
| Original issuer/subject already linked                                | Sign in to the existing Flare account       |
| New identity, auto-provision on, unused email, required claim present | Create an account inheriting Everyone       |
| New identity, auto-provision off                                      | Sign-in rejected; no account is created     |
| New identity using an existing local account's email                  | Sign-in rejected; no automatic linking      |
| Different identity using an existing linked account's email           | Sign-in rejected; the original link remains |
| New identity without an email                                         | Sign-in rejected                            |
| New identity without verified email when required                     | Sign-in rejected                            |

When the ID token has no email, Flare asks the provider's userinfo endpoint for the same subject and takes both the address and `email_verified` from that answer. An `email_verified` in the ID token without an address there vouches for nothing, so an address userinfo doesn't mark verified counts as unverified. Flare 3.2.0 and earlier read only the ID token and refused such a sign-in. Some rolling builds from December 2026 took the ID token's `email_verified` for the userinfo address.

Precreating a local user with the same email does **not** provision an SSO identity. An explicit account-linking flow is not available. Local users continue using their password, and linked users use their original provider identity. Older configuration data containing `allowLinking` may be accepted, but that field is ignored.

Changing providers or issuer URLs can make previously linked identities appear new. Plan such a move as an account migration; simply preserving email addresses does not preserve the link. Flare does not expose a general unlink/relink workflow.

## Two-factor authentication and passkeys

SSO-only accounts use the provider's MFA policy; Flare does not offer local authenticator enrollment without an existing local password. Accounts can register [passkeys](/guide/security#add-a-passkey) after confirming their identity. Passkey sign-in requires device verification and does not perform a fresh round-trip to the SSO provider. Consider that separate sign-in method when planning provider access revocation: a provider logout or deprovisioning does not remove Flare passkeys. The owner can remove them in Sign-in security; deleting the Flare account removes its registered credentials. Revoking Flare sessions alone does not prevent a new passkey sign-in.

If an account has both a local password and a provider binding and enables Flare's authenticator, OIDC sign-in is refused for that account. Use its password plus authenticator/recovery code or a registered passkey. This prevents the provider path from skipping the account's local second factor. Auto-login still has the `/auth/login?local=1` escape route for password and passkey sign-in.

An account can separately enable **Require passkey to sign in**, including an SSO-only account. That opt-in setting blocks OIDC and all password sign-in for the account; it does not remove the provider binding. Activation requires a registered passkey, a recent passkey confirmation, and an account email address. The ten dedicated passkey recovery codes each allow emergency sign-in with the email address alone, without a provider round-trip or password. They are separate from authenticator recovery codes and must remain private.

Use `/auth/login?local=1` for **Sign in with a passkey** or **Use a passkey recovery code** when auto-login would otherwise redirect to the provider. Recovery keeps the requirement on and gives five minutes to add a key, replace the dedicated codes, or explicitly choose **Allow other sign-in methods**. Only disabling the requirement restores OIDC sign-in, subject to the normal provider and authenticator checks.

An SSO-only owner cannot disable the requirement or remove the last optional passkey unless the matching provider remains enabled with an issuer, client ID, and client secret. That local configuration check does not contact the provider or prove continued provider access. If it fails, the requirement and its recovery codes remain in place; restore the provider or register a replacement key before relying on it.

Keep an independently usable administrator method and saved recovery codes before changing the provider. If the administrator requires passkeys, its local password cannot serve as that fallback; keep a spare registered key and dedicated passkey recovery codes. Password resets and the email-policy recovery override do not disable an authenticator, remove registered passkeys, or turn off the requirement.

## Registration and auto-login

**Allow registrations** controls public local password-account creation. **Auto-provision users** independently controls new OIDC account creation. For a private team, restrict access in your identity provider and review both Flare switches. [Invite links](/admin/users#invite-links) always create local password accounts, even while registration is closed; they do not create or link SSO identities.

Neither creates an account before [setup](./setup#_1-create-the-administrator) has created the first administrator.

**OIDC auto-login** simplifies the normal login screen; it is not a mechanism for deleting or cryptographically disabling all local credentials. The local sign-in escape URL is deliberate. The setting also suppresses local email password recovery, so administrators should keep their local fallback password available.

## Verified email versus Flare email policy

The OIDC **Require verified email** setting decides whether a new provider identity can be provisioned. **Settings → Email → Trust verified SSO email** separately decides whether provider proof satisfies Flare's email-verification policy. It is off by default.

When trust is enabled, Flare accepts a verified claim tied to the current account email. It does not use that claim to merge accounts. If trust is later disabled, those users may need local mailbox verification when required by your email policy. [Account email and recovery](/admin/email).

## Common sign-in messages

| Message                                 | Administrator action                                                                                                                              |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Provider did not share an email address | Configure the email claim and requested scopes                                                                                                    |
| Account with this email already exists  | Ask the person to use local sign-in or their original linked identity; do not expect email-based linking                                          |
| Automatic sign-up is disabled           | Review whether auto-provisioning should be enabled for eligible provider users                                                                    |
| Provider has not verified this email    | Complete provider verification or deliberately reconsider the verified-email requirement                                                          |
| Account requires a passkey              | Use local login's passkey or dedicated recovery option; resetting the provider/password does not disable the requirement.                         |
| Account uses local two-factor           | Sign in with the account's password and authenticator or recovery code, or a passkey; SSO stays refused for this account.                         |
| Generic sign-in failure                 | Read the `SSO sign-in failed:` server log line, then check callback URI, issuer discovery, secret, provider logs, public origin, and connectivity |

The passkey and two-factor refusals open the local sign-in form (`/auth/login?local=1`) with the message, so auto-login doesn't send the person straight back to the provider.

If auto-login prevents reaching the normal form, open `/auth/login?local=1`, sign in locally, and repair OIDC in Settings. If the local account is also gated by email verification, use the documented [email operator recovery](/admin/email#recover-from-an-email-lockout) to relax that policy while preserving authentication.
