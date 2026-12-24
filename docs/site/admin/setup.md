---
description: Walk through first-run setup from administrator creation through storage, registration, appearance, email, and a first upload.
---

# First-run setup

Open `/setup` on your new Flare instance. Create your administrator account, choose storage and decide who can join. Appearance and email are optional. After setup, edit your administrator account in **Profile** and instance options in **Settings**.

Choose **Setup guide** in the header on any step to open the guide in a new tab, leaving your entered values in the setup tab. Stable builds from 2.1.0 onward open their release's dedicated setup guide. Earlier versions open their archive homepage, where the original README provides setup instructions or links to the older onboarding guide. Rolling builds open the published rolling guide, which may be ahead of an older rolling installation. Unknown or other prerelease versions open [Versions](/versions) so you can choose documentation. Custom builds use their [package version and release channel](/hosting/configuration#core-environment-variables).

## 1. Create the administrator

Enter a username, email address, and password of at least eight characters and at most 72 UTF-8 bytes; emoji and many accented letters use more than one byte. These are the rules every account follows, so a one-character username still saves later in **Users** or **Profile**. Setup removes spaces around the username and address, never from the password. Flare creates an **Admin** role with the wildcard Administrator permission and assigns it to this first account, granting every permission. It also creates **Everyone**, the editable baseline inherited by all current and future accounts. [Roles](./roles) replace the former fixed account types. Keep its password available even if you plan to enable SSO later.

<Screenshot src="/screenshots/documentation-links/setup-desktop.webp" alt="First-run account form with a Setup guide link in the header" caption="Keep the setup guide alongside the form as you create the first administrator." />

::: details Find the guide on a phone
<div style="max-width: 390px; margin-inline: auto">
<Screenshot src="/screenshots/documentation-links/setup-mobile.webp" alt="Mobile first-run setup with the Setup guide link above the account form" caption="Setup guide remains available at every step on narrow screens." />
</div>
:::

The initial administrator is explicitly exempt from required email verification so an optional email step cannot lock you out. That exemption does not prove ownership of the address and does not, on its own, enable password recovery. Verify a recovery address after email is configured.

Only this form creates the first account. Until it has, registration is closed to everyone, invite links included: `POST /api/auth/register` answers `404` with an empty body, as it does while registration is closed, and SSO sign-in creates no account. In 3.2.0 and earlier, a registration sent before setup created the first account, as an administrator, and setup could no longer run. Instances that have finished setup see no change.

## 2. Choose storage

Choose **Local storage** if you mounted persistent storage at `/app/uploads`. Choose **S3-compatible storage** if you have a bucket ready, then enter its bucket, region, access key, secret key, and optional custom endpoint/path-style preference.

<Screenshot src="/screenshots/documentation-links/setup-storage.webp" alt="Setup storage step with empty S3 bucket and connection fields and the Setup guide link above" caption="S3 lets file storage live separately from the application server." />

Setup validates required fields and URL syntax. It does **not** connect to the bucket or verify object permissions. Upload, preview, download, avatar, and delete tests after setup confirm the actual integration. See [storage behavior](/hosting/storage) before choosing a backend, especially if the bucket disables ACLs.

**Settings → Storage** applies the same checks when you change storage later and saves nothing that fails them. There, a key field left blank keeps the key you saved here, until you change the bucket, region, endpoint or path style: then enter both keys again in the same save. See [S3 storage](../hosting/storage).

## 3. Choose who can join

Allow registration for an open community instance, or close registration and create accounts through Users. If closed, set a message explaining how people can request access. People can still join a closed instance with an [invite link](/admin/users#invite-links); only administrators can create one until you allow others to.

You can go back and edit the first three steps before creating the instance. Creation saves the administrator and core configuration together. After it succeeds, these choices are managed in Settings and Users rather than rerunning account creation.

Choose **Create my instance** to go straight to [Ready](#_6-open-your-workspace). To choose a starting look or configure email during setup, turn on **Set up appearance and email now** before creating the instance. You can still skip either step. Leaving the switch off keeps the default appearance and leaves email off. You can configure both in Settings later.

<Screenshot src="/screenshots/documentation-links/setup-access.webp" alt="Access step with registration choices, the administrator and storage summary, and the optional appearance and email switch off" caption="Leave the switch off to open your workspace after creation." />

## 4. Make it yours, or keep the defaults

Choose an instance name, tagline, and starting look. **Live preview** shows the dark appearance. Only **Save and continue** publishes the design. **Set up appearance later** keeps the published design unchanged. Choosing the Flare default retains the original theme. The other looks match the studio's Orbit, Tide, and Ember presets described in [Appearance](./appearance#theme).

<Screenshot src="/screenshots/documentation-links/setup-appearance.webp" alt="Setup appearance step showing the Flare default starting look and the Setup guide link" caption="Keep the Flare default or preview a starting look before publishing it." />

For paired palettes, typography, backgrounds, logos, share-page layouts, and portable packs, open the [full appearance studio](/admin/appearance) after setup. Resuming onboarding begins from the published appearance, preserves fields the simple editor does not expose, and keeps an existing studio draft intact. If another administrator changes appearance while you are editing, reload and review the latest state before saving.

## 5. Add account email, optionally

Choose **Password recovery only** or **Recovery + verify new users** to turn email on with that policy, or choose **Set up email later** to skip the step. You can also choose **Skip for now** above the form without scrolling through the mail settings. To enable email, configure SMTP and test the connection, then send a test message and check the inbox. Save when it works. If [`FLARE_EMAIL_VERIFICATION_MODE`](/hosting/configuration#recovery-verification-and-address-changes) is `all_users`, turning email on also shows **Account features**: check the count of affected accounts, which can include your own, and confirm before **Save and continue**.

<Screenshot src="/screenshots/documentation-links/setup-email.webp" alt="Optional email setup with email left for later and the Setup guide link still available" caption="Choose whether to configure account email now or set it up later." />

Email failures do not undo completed setup. Skipping this step leaves existing email settings unchanged. You can configure sending, recovery, verification, branding, and delivery limits later under [Settings → Email](/admin/email).

## 6. Open your workspace

The ready step links to the workspace, a first upload, and the appearance studio. When email is configured, verify your own address from here. Upload a small file, copy its share link, open it in a signed-out browser, and download the bytes to confirm your storage path works.

## Refreshing or resuming setup

Before account creation, form values live only in memory. Refreshing starts over; passwords and storage credentials are not put in browser storage or URLs.

After creation, the address names the current step: `/setup?step=appearance`, `email`, or `ready`. Refreshing returns to that step; any other value opens the appearance step. If automatic sign-in fails, the account has still been created; use the offered sign-in link, and signing in returns you to the same step. A signed-out administrator can sign in to continue, but accounts without Administrator cannot administer setup. Older `/setup/email` links redirect to the email step in the unified flow.

Existing instances are not forced through setup after upgrading. Flare shows the setup form only when its database answers and holds no accounts. While Flare can't read its database, the home page and `/setup` show **Couldn’t load this page**, and other pages no longer send you to setup; earlier versions showed the first-run form during a database outage. See [Couldn’t load this page](/hosting/troubleshooting#couldn-t-load-this-page). If an established installation presents a fresh setup form while its database is reachable, Flare is connected to a database with no accounts. Check the database connection and persistent volumes before completing setup again; you may be looking at an empty database.
