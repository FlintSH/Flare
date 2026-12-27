---
description: Configure SMTP, recover local accounts, roll out email verification, brand messages, and diagnose delivery safely.
---

# Account email

Flare can send verification, password recovery, and email-change messages through your SMTP provider. **Sending, password recovery, and required verification are separate choices.** You can enable recovery for your users without making verification a condition of using the instance.

Open **Settings → Email** with `settings.read` and `settings.email`. [Verification and exemptions for individual users](./users#manage-verification-and-recovery-access) require `users.email` and permission to manage the account. **Administrator** includes all three permissions. Flare queues messages in PostgreSQL and sends them itself, so you need no separate queue or worker container.

<Screenshot src="/screenshots/email/settings.png" alt="Flare email settings with SMTP provider configuration and testing controls" caption="Test your provider before enabling automatic account mail." />

## Set up delivery

1. Enter the SMTP hostname and port supplied by your provider.
2. Select **TLS** for implicit TLS, usually port 465, or **STARTTLS (required)** for a connection that must upgrade to TLS, usually port 587. Flare defaults to TLS on 465.
3. Enable authentication and enter the provider's username and password. An explicitly trusted local relay can use no authentication and/or no encryption when appropriate to that relay.
4. Set a sender address the provider authorizes, a display name, and optional Reply-To.
5. Set the public Flare URL, or let it use `NEXTAUTH_URL`. It must use HTTPS outside localhost testing. Keep it on the same origin as `NEXTAUTH_URL`: it only builds the links in messages, and someone who signs in at another origin can't change their account email there.
6. Choose **Test connection**, then **Send test email** to an address you control. Open the inbox to confirm receipt.
7. Turn on **Enable email** and choose **Save email settings** when you are satisfied with the result.

The bar with **Save email settings** sits at the end of the settings and shows whether you have unsaved changes. Its buttons become available once you change something; **Discard** returns every field to the saved settings. Email settings save separately from the rest of Settings. **Delivery status**, below the bar, is not part of that save; its **Refresh delivery status** and **Retry delivery** buttons act immediately.

You can test a draft before saving it or enabling automatic email. **Test connection** checks connectivity and authentication. Enter a recipient to enable **Send test email**. Flare tries once and counts the message toward the daily cap. SMTP acceptance of the sender and recipient does not guarantee inbox delivery.

Flare explains invalid settings and common SMTP errors. For **Could not update email settings**, check the server log for unreadable settings, an invalid `FLARE_EMAIL_*` override or a missing, short or changed encryption key. Testing or enabling delivery requires a working key. You can [disable delivery](#recover-from-an-email-lockout) without one.

Certificate verification stays enabled. For a private relay with a custom certificate authority, supply the CA in advanced SMTP settings or through `FLARE_EMAIL_SMTP_CA_FILE`.

Some providers require an app password. Flare never displays the saved SMTP password. Leave it blank to keep it. If you change the SMTP host, port, security mode or username, re-enter or clear the password. When the environment supplies the password, you cannot change those fields in the form. The same rules apply to **Test connection** and **Send test email**. Keep the encryption key stable across deployments.

Saved email settings, including the access policy, apply from the next request on every replica. [Environment overrides](#environment-managed-configuration) take precedence.

## Choose an access policy

| Verification mode               | New accounts                                         | Existing accounts                            |
| ------------------------------- | ---------------------------------------------------- | -------------------------------------------- |
| **Off**                         | Can use Flare without verifying                      | Keep access and can enroll if recovery is on |
| **Optional**                    | Get a verification link and can use Flare right away | Keep access                                  |
| **Required for new users only** | Must verify to use protected features                | Earlier accounts keep access                 |
| **Required for all users**      | Must verify to use protected features                | Only earlier accounts get the grace period   |

The default is **Off**. Switching from **Required for new users only** (`new_users`) to **Required for all users** (`all_users`) keeps the original enforcement date. Accounts created since then must still verify immediately. Earlier accounts get **7 days** by default from the switch, configurable from 0 to 90 days. Turning enforcement off and back on sets a new start date.

Before switching to **Required for all users** in the dashboard, review **Affected by this policy** and tick the confirmation box. The count includes every account that is neither verified nor exempt, even those already required to verify. If it's unavailable, choose **Refresh affected-user count**. Changing any email setting clears the count and discards results for the previous draft. At least one administrator who can sign in must have a verified address or an explicit exemption. Otherwise Flare refuses the save with `409` and keeps the previous policy.

When verification is required, a user can sign in to the restricted account flow and complete verification, but normal protected features and authenticated uploads remain gated until they do. Exempt users retain access without proving an address. You can choose whether administrator-created users **inherit** the policy or are **exempt**.

<Screenshot src="/screenshots/email/policies.png" alt="Email policy controls for verification, recovery, and existing-user grace periods" caption="Recovery and verification can be rolled out independently." />

### A staged rollout for an existing instance

1. Configure and test SMTP with recovery/verification enforcement still off.
2. Enable sending and password recovery.
3. Enroll and verify your administrator recovery address from Profile.
4. Ask existing users to enroll their own addresses while they still have access.
5. Enable optional or new-user verification if desired.
6. Only move to all-user enforcement after reviewing its impact and allowing a realistic grace period.

An upgrade leaves email disabled and keeps existing access unchanged. Older `emailVerified` timestamps may have been created without an actual mailbox confirmation, so Flare does not accept them as proof. No upgrade automatically sends enrollment mail to old accounts.

## Password recovery

Recovery works for **local-password accounts whose current email address has verified proof**. It is disabled by default. Once enabled, an eligible user can request a reset from the sign-in flow, open the link, and submit a new password.

Reset links expire after **30 minutes**. Opening a link leaves it usable until the user submits the reset. The new password must be at least 8 characters and at most 72 UTF-8 bytes. Flare stores only its Argon2id hash.

A successful reset signs the user out of every browser, disconnects every [agent they signed in](./agents#decide-who-can-connect-agents), cancels any pending email change and invalidates outstanding account email links. Named API tokens, including those used by agents, and individually connected screenshot tools keep working. **Rotate upload tokens after a password reset** is off by default. It replaces only the account upload token used by older screenshot tool setups.

For requests within the [resend and hourly limits](#limits-and-delivery-history), Flare replies _If this address is eligible for recovery, a password reset email will arrive shortly._ The reply is the same for unknown addresses and when Flare can't queue the message, including at the daily cap. For queue failures the server logs **Password reset email could not be queued** with the reason. A saved address or a verification exemption alone does not enable recovery.

A password reset does not disable [two-factor authentication](/guide/security), reset either recovery-code set, remove passkeys, or turn off **Require passkey to sign in**. With that requirement off, a user with local two-factor authentication still needs their authenticator or an unused authenticator recovery code after resetting the password. With it on, the new password cannot sign in: use a registered passkey or a dedicated passkey recovery code. Email verification remains enforced after passkey or emergency recovery sign-in when required by policy.

SSO-only accounts recover through their provider, or, when they require passkeys, with a registered passkey or a dedicated passkey recovery code. OIDC auto-login's `enforceSso` setting disables local email password recovery but keeps the local login page. Keep an administrator method that remains usable under the account's own requirement.

## Email changes

With email enabled, confirmed changes are available by default. Users recently authenticate, request a new address, and confirm it before it replaces the current one. You can additionally require approval at the old address.

The old address stays active until the required confirmations finish. Verification and address-change links work for **24 hours** and require explicit confirmation. Opening a message with a link scanner cannot confirm it. Cancelling a change invalidates its pending links. Completing the change signs the user out of every browser and disconnects their signed-in agents.

If you require approval at the old address, users must first verify that address, then approve the change there before confirming the new one. Enabling this requirement while a change is pending may mean the user needs to start again to get both links.

When an account requires passkeys, starting enrollment or a confirmed email change requires a passkey or dedicated passkey-recovery sign-in within five minutes, including for SSO-only accounts. Password or provider proof does not replace it. Changing the address preserves the requirement and dedicated codes; future emergency sign-in uses the new address. Other address-verification and mailbox-approval rules remain in force.

## SSO email trust

Two separate controls affect SSO:

- **Settings → Access → Require verified email** controls whether a new OIDC identity needs the provider's `email_verified=true` claim before Flare creates its account.
- **Settings → Email → Advanced email settings → Accept verified addresses from SSO** controls whether that provider proof also satisfies Flare's account-email policy.

The second control is off by default. When enabled, proof is tied to the account's current email and configured identity, and OIDC sign-in never downgrades an account's locally verified email status or updates email verification on accounts blocked from SSO by local two-factor authentication or a passkey requirement. Disabling trust stops accepting proof based solely on an OIDC claim. Neither option links accounts with matching email addresses. [Full SSO guide](/admin/sso).

## Brand account messages

Advanced branding includes instance name, logo URL, accent color, support address, footer, introductory text, subject prefix, and separate verification/reset/change subjects. The message that asks the current address to approve a change always has the subject **Approve your email address change**, after your prefix. Flare generates HTML and plain-text versions and escapes the configured text. It does not accept arbitrary HTML email templates, attachments, or executable template code.

Use sender-domain SPF, DKIM, and DMARC settings as provided by your mail service. Flare does not receive provider bounce webhooks in this release, so investigate provider logs when mail is accepted but does not arrive.

## Limits and delivery history

Flare limits account email requests to 20 per hour per [client address](/hosting/reverse-proxy#client-addresses-and-rate-limits) and 5 per hour per recipient, with 60 seconds between requests for the same recipient. Each window starts with its first counted request. Going over a limit returns `429` with the seconds remaining in `Retry-After`. Refusals don't extend the window. Configure your reverse proxy to supply trusted client addresses. All replicas share the counters in PostgreSQL.

The instance can queue **500 messages per day** by default. Set **Maximum messages per day** in **Advanced email settings** to a value from 1 to 100,000. The count resets at **midnight UTC**. Test messages and messages later rejected by SMTP count too. Retrying the same message doesn't count again.

At the daily cap, registrations, administrator-created accounts and account changes that require mail fail with `400` and _The daily email sending limit has been reached. Try again tomorrow or contact your administrator._ [Password reset requests](#password-recovery) still get the usual generic reply. A completed password reset or address change goes through even if Flare has to skip its notification.

Queued messages survive restarts. Each Flare process checks for due work every 5 seconds and wakes the mail worker when a message is ready or a delivery lease has expired. The worker also runs once a minute as a fallback. It uses the current settings. Up to 2 messages can be in delivery at once across the instance, including tests.

Flare makes **up to 3 attempts** per queued message. After a temporary failure it waits 60 seconds before the first retry and 120 seconds before the second. An authentication failure or SMTP `5xx` rejection stops automatic retries immediately. Flare also stops if the link would expire by the next attempt. SMTP connection, greeting, DNS and socket timeouts are each 15 seconds.

If a process stops during delivery, another can retry after the 2-minute lease expires. A message with no attempts left is marked failed. A crash after SMTP acceptance can deliver the same message twice, but account links remain single-use.

**Settings → Email → Delivery status** shows counts and the 25 most recent messages with masked recipients and sanitized errors. **Sent** means the SMTP server accepted the message. After fixing a failure, choose **Retry delivery** to reset the attempt count and requeue the same message. Flare refuses a retry if the link expired, was used or replaced, no longer matches the account token, or belongs to a disabled feature. Flare clears sent and expired message bodies and keeps delivery history for 14 days from creation.

Turning off **Enable email** and saving immediately cancels pending and processing mail. While delivery is off, including through `FLARE_EMAIL_ENABLED=false`, the worker cancels pending and failed messages and any processing messages whose leases have expired. Cancellation clears the stored message contents. Turning delivery back on cannot resume cancelled mail. Request fresh links as needed. SMTP failures alone leave the verification policy and container liveness unchanged.

## Environment-managed configuration

For deployment-managed SMTP, add settings to the app's environment. This example uses a mounted password file:

```dotenv
FLARE_EMAIL_ENABLED=true
FLARE_EMAIL_SMTP_HOST=smtp.example.com
FLARE_EMAIL_SMTP_PORT=587
FLARE_EMAIL_SMTP_SECURITY=starttls
FLARE_EMAIL_SMTP_AUTHENTICATION=true
FLARE_EMAIL_SMTP_USERNAME=flare
FLARE_EMAIL_SMTP_PASSWORD_FILE=/run/secrets/flare_smtp_password
FLARE_EMAIL_FROM_ADDRESS=flare@example.com
FLARE_EMAIL_PUBLIC_URL=https://files.example.com
FLARE_EMAIL_RECOVERY_ENABLED=true
FLARE_EMAIL_VERIFICATION_MODE=new_users
```

Mount the file so the app user can read it and pass the variables to the Flare service. Adding keys to Compose's `.env` alone does not pass them into the container. Set either the variable or its `_FILE` form for each value. Recreate the app when you change an environment variable, including a file path. Flare rereads the contents of mounted `_FILE` files each time it loads the email settings, so a change visible at the same path needs no restart.

Every operator-facing email setting has an override and optional `_FILE` form, named `FLARE_EMAIL_` plus the setting's key in upper snake case: **Accounts created by administrators** (`verification.adminCreated`) is `FLARE_EMAIL_VERIFICATION_ADMIN_CREATED`. Overrides take precedence and never overwrite the saved fallback. Settings → Email shows **Managed by environment** under each overridden control and keeps it read-only. See the [complete variable/default reference](/hosting/configuration#email-environment-variables).

## Recover from an email lockout

At the deployment layer, set:

```dotenv
FLARE_EMAIL_ENABLED=false
```

Recreate the app with that value in its environment. Flare can disable automatic delivery and local email verification enforcement without a usable email encryption key. The worker [cancels queued mail](#limits-and-delivery-history), so restoring the key won't bring those messages back. To keep sending while relaxing the access gate, use `FLARE_EMAIL_VERIFICATION_MODE=off` instead.

Open `/auth/login?local=1` and use an allowed administrator method: the local password and required authenticator, or a passkey. If that account requires passkeys, use a passkey or dedicated passkey recovery code instead of the password. Repair the configuration, verify recovery access, then remove the override and redeploy. This does not reset passwords, bypass authentication, disable SSO configuration, or turn off a passkey requirement.

If decryption is the problem, restore the original key from your secret backup. Changing to a new key requires re-entering credentials and replacing affected queued messages. It also makes webhook signing secrets unreadable, and creators can no longer copy existing invite links again, although those links keep working. [Key rotation and backups](/hosting/maintenance#secrets-and-key-rotation).
